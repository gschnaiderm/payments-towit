import { TransactionStatus } from "@/types/transaction";
import { db, type Tx } from "@/db";
import { users, payments, refunds, disbursements, type PaymentRow } from "@/db/schema";
import { and, asc, desc, eq, isNull, ilike, SQL, sql, or } from "drizzle-orm";

import { ActionErrorCode } from "@/types/error";

interface TransactionResult {
    status: number;
    body: { message?: string; error?: string; code?: ActionErrorCode; };
}

export interface RefundResponse {
    transaction_id: string;
    trip_id: string;
    clerk_id: string;
    amount: string;
    refund_type: "TOTAL" | "PARTIAL";
    status: TransactionStatus;
    created_at: Date;
    deleted_at: Date | null;
}

export interface GetRefundsParams {
    userId?: number;
    search?: string;
    status?: string;
    sort?: string;
    page: number;
    itemsPerPage: number;
    includeDeleted?: boolean;
}

export async function getFilteredRefunds(params: GetRefundsParams) {
    const {
        userId,
        search,
        status,
        sort,
        page = 1,
        itemsPerPage = 25,
        includeDeleted = false
    } = params;

    const offset = (page - 1) * itemsPerPage;
    const conditions: SQL[] = [];

    // 1. Filter by user
    if (userId) {
        conditions.push(eq(refunds.id_user, userId));
    }

    // 2. Soft delete filter
    if (!includeDeleted) {
        conditions.push(isNull(refunds.deleted_at));
    }

    // 3. Filter by status
    if (status && status !== "ALL") {
        conditions.push(eq(refunds.status, status as TransactionStatus));
    }

    // 4. Search: partial match on trip_id or on the transaction UUID as text
    if (search) {
        const searchTerm = `%${search}%`;
        conditions.push(
            or(
                ilike(refunds.trip_id, searchTerm),
                ilike(sql`${refunds.transaction_id}::text`, searchTerm)
            )! // or() is typed as possibly undefined, but it always gets two conditions here
        );
    }

    // Combine the conditions (1=1 when there are none)
    const whereClause = conditions.length > 0 ? and(...conditions)! : sql`1=1`;

    // 5. ORDER BY from a whitelist of sort keys
    // (refunds has no updated_at column, so only created_at and amount)
    let orderByCondition;
    switch (sort) {
        case "amount_desc": orderByCondition = desc(refunds.amount); break;
        case "amount_asc": orderByCondition = asc(refunds.amount); break;
        case "created_asc": orderByCondition = asc(refunds.created_at); break;
        case "created_desc":
        default:
            orderByCondition = desc(refunds.created_at);
            break;
    }

    // 6. Run the page query and the count in parallel
    const [data, [{ totalCount }]] = await Promise.all([
        db.select({
            transaction_id: refunds.transaction_id,
            trip_id: refunds.trip_id,
            clerk_id: users.id_clerk,
            amount: refunds.amount,
            refund_type: refunds.refund_type,
            status: refunds.status,
            created_at: refunds.created_at,
            deleted_at: refunds.deleted_at,
        })
            .from(refunds)
            .innerJoin(users, eq(refunds.id_user, users.id_user))
            .where(whereClause)
            .orderBy(orderByCondition)
            .limit(itemsPerPage)
            .offset(offset),

        db.select({ totalCount: sql<number>`count(*)` })
            .from(refunds)
            .innerJoin(users, eq(refunds.id_user, users.id_user))
            .where(whereClause)
    ]);

    const count = Number(totalCount);
    const totalPages = Math.ceil(count / itemsPerPage);
    const hasNextPage = page < totalPages;

    // 7. Response with both shapes
    return {
        // Legacy keys (read by the pages in this repo)
        refunds: data,
        hasNextPage,

        // Current keys (control plane / API callers)
        data,
        meta: {
            totalCount: count,
            page,
            limit: itemsPerPage,
            totalPages,
        }
    };
}



export async function processRefundTransaction(
    userId: number,
    tripId: string,
    refundType: "TOTAL" | "PARTIAL",
    isLateWebhook: boolean = false,
    externalTx?: Tx, // Caller's transaction (the webhook already holds the payment lock)
    preFetchedPayment?: PaymentRow // Payment row the caller already locked with FOR UPDATE
): Promise<TransactionResult> {

    // The logic runs on whichever transaction we get: the caller's or a new one
    const executeLogic = async (tx: Tx): Promise<TransactionResult> => {
        let paymentRecord: PaymentRow | undefined = preFetchedPayment;

        if (!paymentRecord) {
            const [fetched] = await tx.select()
                .from(payments)
                .where(and(eq(payments.trip_id, tripId), isNull(payments.deleted_at)))
                .for('update');
            paymentRecord = fetched;
        }

        if (!paymentRecord) {
            return { status: 404, body: { error: "Payment for this trip not found.", code: "PAYMENT_NOT_FOUND" } };
        }

        const isValidStatus = paymentRecord.status === "COMPLETED" || (isLateWebhook && paymentRecord.status === "CANCELLED");

        if (paymentRecord.status === "PENDING" && !isLateWebhook) {
            await tx.update(payments)
                .set({ status: "CANCELLED", updated_at: new Date() })
                .where(eq(payments.transaction_id, paymentRecord.transaction_id));

            return { status: 200, body: { message: "Payment was pending and has been cancelled." } };
        }

        if (isValidStatus) {
            const [existingRefund] = await tx.select()
                .from(refunds)
                .where(and(eq(refunds.trip_id, tripId), isNull(refunds.deleted_at)));

            if (existingRefund) {
                return { status: 409, body: { error: "Refund already processed for this trip.", code: "ACTIVE_REFUND_EXISTS" } };
            }

            const [existingDisbursement] = await tx.select()
                .from(disbursements)
                .where(and(eq(disbursements.trip_id, tripId), isNull(disbursements.deleted_at)));

            if (existingDisbursement) {
                return { status: 409, body: { error: "Cannot process refund. Payment has already been disbursed.", code: "ACTIVE_DISBURSEMENT_EXISTS" } };
            }

            await tx.insert(refunds).values({
                trip_id: tripId,
                id_user: userId,
                amount: paymentRecord.amount,
                refund_type: refundType,
                status: "COMPLETED",
                deleted_at: null
            });

            await tx.update(users)
                .set({ balance: sql`${users.balance} + ${paymentRecord.amount}` })
                .where(eq(users.id_user, userId));

            return { status: 201, body: { message: "Refund processed successfully. Balance credited." } };
        }

        return { status: 400, body: { error: `Cannot process refund. Current payment status is: ${paymentRecord.status}`, code: "SERVER_ACTION_ERROR" } };
    };

    // If we already have a transaction (like in the MercadoPago webhook), we use it. If not (like in the API endpoint), we create a new one.
    if (externalTx) {
        return await executeLogic(externalTx);
    } else {
        return await db.transaction(executeLogic);
    }
}

export async function cancelRefundSafely(transactionId: string) {
    try {
        return await db.transaction(async (tx) => {
            const records = await tx.select()
                .from(refunds)
                .where(and(eq(refunds.transaction_id, transactionId), isNull(refunds.deleted_at)))
                .limit(1)
                .for('update');

            const record = records[0];

            if (!record) {
                return { success: false, message: "Refund not found or already cancelled." };
            }

            // If the refund was already completed, reverse the balance change
            if (record.status === "COMPLETED") {
                await tx.update(users)
                    .set({ balance: sql`${users.balance} - ${record.amount}` })
                    .where(eq(users.id_user, record.id_user));
            }

            await tx.update(refunds)
                .set({ deleted_at: new Date(), status: 'CANCELLED' })
                .where(eq(refunds.transaction_id, transactionId));

            return { success: true, message: "Refund cancelled successfully." };
        });
    } catch (error) {
        console.error(`[Service Error] Failed to cancel refund ${transactionId}:`, error);
        return { success: false, message: "Internal error in the database while cancelling the refund." };
    }
}