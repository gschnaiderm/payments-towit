// src/app/api/disbursements/route.ts
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { users, payments, disbursements, refunds } from "@/db/schema";
import { eq, and, sql, isNull } from "drizzle-orm";
import { TransactionStatus } from "@/types/transaction";
import { getPaymentsUser } from "@/db/queries/users";
import { getFilteredDisbursements, GetDisbursementsParams } from "@/services/disbursement.service";
import { authenticateRequest } from "@/app/lib/auth";

import { ActionErrorCode } from "@/types/error";

interface DisbursementRequestBody {
    clerkId: string;
    tripId: string;
    feePercentage: number; // a percentage: 15 means 15%
}

interface TransactionResult {
    status: number;
    body: {
        message?: string;
        error?: string;
        code?: ActionErrorCode;
    };
}



async function executeDisbursementTransaction(
    clerkId: string,
    tripId: string,
    feePercentage: number
): Promise<TransactionResult> {

    const driver = await getPaymentsUser(clerkId);
    if (!driver) {
        return { status: 404, body: { error: "Driver not found in database", code: "NOT_FOUND" } };
    }

    if (driver.is_banned) {
        return { status: 403, body: { error: "User is banned from receiving disbursements", code: "USER_BANNED" } };
    }

    try {
        return await db.transaction(async (tx) => {
            const paymentRecords = await tx.select()
                .from(payments)
                .where(and(eq(payments.trip_id, tripId), isNull(payments.deleted_at)))
                .for('update');
            const paymentRecord = paymentRecords[0];

            if (!paymentRecord) {
                return { status: 404, body: { error: "Trip payment not found", code: "PAYMENT_NOT_FOUND" } };
            }

            const existingDisbursement = await tx.select()
                .from(disbursements)
                .where(and(eq(disbursements.trip_id, tripId), isNull(disbursements.deleted_at)))
                .limit(1);

            if (existingDisbursement.length > 0) {
                console.warn(`[Concurrency] Double disbursement attempt blocked for trip: ${tripId}`);
                return { status: 409, body: { error: "Conflict: The trip has already been disbursed.", code: "ACTIVE_DISBURSEMENT_EXISTS" } };
            }

            const existingRefund = await tx.select()
                .from(refunds)
                .where(and(eq(refunds.trip_id, tripId), isNull(refunds.deleted_at)))
                .limit(1);

            if (existingRefund.length > 0) {
                console.warn(`[Concurrency] Disbursement attempt blocked for refunded trip: ${tripId}`);
                return { status: 409, body: { error: "Cannot disburse. Payment has already been refunded.", code: "ACTIVE_REFUND_EXISTS" } };
            }

            if (paymentRecord.status !== "COMPLETED") {
                return { status: 400, body: { error: `Cannot disburse. Payment status is ${paymentRecord.status}`, code: "PAYMENT_NOT_FOUND" } };
            }

            const platformFee = Number(paymentRecord.amount) * (feePercentage / 100);
            const netAmount = Number(paymentRecord.amount) - platformFee;

            // If the trip was disbursed concurrently, the partial unique index rejects this insert (23505)
            await tx.insert(disbursements).values({
                trip_id: tripId,
                id_user: driver.userId,
                amount: netAmount.toFixed(2),
                platform_fee: platformFee.toFixed(2),
                status: "COMPLETED",
                deleted_at: null,
            });

            await tx.update(users)
                .set({
                    balance: sql`${users.balance} + ${netAmount.toFixed(2)}`
                })
                .where(eq(users.id_user, driver.userId));

            return { status: 201, body: { message: "Disbursement successful" } };
        });

    } catch (error) {
        if (isUniqueViolation(error)) {
            console.warn(`[Concurrency] Double disbursement attempt blocked for trip: ${tripId}`);
            return { status: 409, body: { error: "Conflict: The trip has already been disbursed.", code: "ACTIVE_DISBURSEMENT_EXISTS" } };
        }

        console.error(`Critical DB error during disbursement for trip ${tripId}:`, error);
        return { status: 500, body: { error: "Internal server error during transaction", code: "DATABASE_ERROR" } };
    }
}

// Postgres unique_violation (SQLSTATE 23505)
function isUniqueViolation(error: unknown): boolean {
    if (typeof error !== "object" || error === null) return false;
    const { code, message } = error as { code?: unknown; message?: unknown };
    return code === "23505" || (typeof message === "string" && message.includes("unique constraint"));
}

export async function POST(req: NextRequest) {
    try {
        const authError = authenticateRequest(req);
        if (authError) return authError;

        const body = (await req.json()) as DisbursementRequestBody;
        const { clerkId, tripId, feePercentage } = body;

        if (!clerkId || !tripId || feePercentage === undefined) {
            return NextResponse.json({ error: "Missing required parameters", code: "VALIDATION_ERROR" }, { status: 400 });
        }

        if (feePercentage < 0 || feePercentage >= 100) {
            return NextResponse.json({ error: "Fee percentage must be between 0 and 99", code: "VALIDATION_ERROR" }, { status: 400 });
        }

        const result = await executeDisbursementTransaction(clerkId, tripId, feePercentage);

        return NextResponse.json(result.body, { status: result.status });

    } catch (error) {
        console.error("Critical server error in POST /api/disbursements:", error);
        return NextResponse.json({ error: "Internal server error", code: "SERVER_ERROR" }, { status: 500 });
    }
}

export async function GET(req: NextRequest) {
    try {
        // 1. Service-to-service authentication (API key)
        const authError = authenticateRequest(req);
        if (authError)
            return authError;

        // 2. Read the query parameters
        const { searchParams } = new URL(req.url);

        const params: GetDisbursementsParams = {
            page: Number(searchParams.get("page")) || 1,
            itemsPerPage: Number(searchParams.get("limit")) || 25,
            search: searchParams.get("search") || undefined,
            status: searchParams.get("status") || undefined,
            sort: searchParams.get("sort") || undefined,
            includeDeleted: true,
        };

        // 3. Query through the service layer
        const result = await getFilteredDisbursements(params);

        return NextResponse.json(result, { status: 200 });

    } catch (error) {
        console.error("[GET /api/disbursements] Internal error:", error);
        return NextResponse.json(
            { error: "Internal server error while listing disbursements.", code: "SERVER_ERROR" },
            { status: 500 }
        );
    }
}
