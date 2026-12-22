import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { payments } from "@/db/schema";
import { getPaymentsUser } from "@/db/queries/users";
import { and, eq, isNull } from "drizzle-orm";
import { getFilteredPayments, GetPaymentsParams } from "@/services/payment.service";
import { authenticateRequest } from "@/app/lib/auth";


interface PaymentPayload {
    tripId: string;
    clerkId: string;
    amount: number;
}

export async function POST(req: NextRequest) {
    try {
        // Authorize
        const authError = authenticateRequest(req);
        if (authError) return authError;

        // Parse and Validate Data
        const body = await req.json();
        const validationError = requestDataValidation(body);
        if (validationError) return validationError;

        const { tripId, clerkId, amount } = body as PaymentPayload;

        const newTransactionId = await executePaymentInsertion(tripId, clerkId, amount);
        if (!newTransactionId) {
            console.warn(`Payment for tripId ${tripId} already exists. ClerkId: ${clerkId}, Amount: ${amount}`);
            return NextResponse.json(
                { error: "Payment already exists.", code: "ACTIVE_PAYMENT_EXISTS" },
                { status: 409 }
            );
        }

        return NextResponse.json(
            {
                message: "Transaction created successfully",
                transaction_id: newTransactionId
            },
            { status: 201 }
        );

    } catch (error) {
        if (error instanceof Error && error.message === 'BANNED_USER') {
            return NextResponse.json(
                { code: "BANNED_USER" },
                { status: 403 }
            );
        }
        console.error("Critical error in /api/payments:", error);
        return NextResponse.json(
            { error: "Internal server error", code: "SERVER_ERROR" },
            { status: 500 }
        );
    }
}

function requestDataValidation(payload: Partial<PaymentPayload>): NextResponse | null {
    const { tripId, clerkId, amount } = payload;

    if (!tripId || typeof tripId !== "string" || !clerkId || typeof clerkId !== "string" || typeof amount !== "number") {
        return NextResponse.json(
            { error: "Invalid payload. tripId (string), clerkId (string) and amount (number) are required.", code: "VALIDATION_ERROR" },
            { status: 400 }
        );
    }

    if (amount <= 0) {
        return NextResponse.json({ error: "The amount must be greater than 0", code: "VALIDATION_ERROR" }, { status: 400 });
    }

    return null;
}

async function executePaymentInsertion(tripId: string, clerkId: string, amount: number): Promise<string | null> {
    const user = await getPaymentsUser(clerkId);
    if (!user) {
        throw new Error(`Clerk user ${clerkId} does not exist in the local database.`);
    }

    if (user.is_banned) {
        throw new Error('BANNED_USER');
    }

    const existingPayment = await db.select()
        .from(payments)
        .where(
            and(
                eq(payments.trip_id, tripId),
                isNull(payments.deleted_at)
            )
        )
        .limit(1);

    if (existingPayment.length > 0) {
        console.warn(`[DB] Duplicate payment attempt blocked for trip: ${tripId}`);
        return null;
    }

    const result = await db.insert(payments).values({
        trip_id: tripId,
        id_user: user.userId,
        amount: amount.toString(),
        status: "PENDING",
        external_id: null,
        deleted_at: null,
    }).returning({
        transactionId: payments.transaction_id,
    });

    if (result.length === 0) {
        return null;
    }

    return result[0].transactionId;
}

export async function GET(req: NextRequest) {
    try {
        // 1. Service-to-service authentication (API key)
        const authError = authenticateRequest(req);
        if (authError) return authError;

        // 2. Read the query parameters (the API's `limit` maps to itemsPerPage)
        const { searchParams } = new URL(req.url);

        const params: GetPaymentsParams = {
            page: Number(searchParams.get("page")) || 1,
            itemsPerPage: Number(searchParams.get("limit")) || 25,
            search: searchParams.get("search") || undefined,
            status: searchParams.get("status") || undefined,
            sort: searchParams.get("sort") || undefined,
            includeDeleted: true,
        };

        // 3. Query through the service layer
        const result = await getFilteredPayments(params);

        return NextResponse.json(result, { status: 200 });

    } catch (error) {
        console.error("[GET /api/payments] Internal error:", error);
        return NextResponse.json(
            { error: "Internal server error while listing payments.", code: "SERVER_ERROR" },
            { status: 500 }
        );
    }
}
