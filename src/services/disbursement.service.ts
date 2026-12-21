import { TransactionStatus } from "@/types/transaction";
import { db } from "@/db";
import { disbursements, users } from "@/db/schema";
import { eq, isNull, and, sql, SQL, ilike, desc, asc, or } from "drizzle-orm";

interface ServiceResponse {
  success: boolean;
  message?: string;
}

export interface DisbursementResponse {
  transaction_id: string;
  trip_id: string;
  clerk_id: string;
  amount: string;
  platform_fee: string;
  status: TransactionStatus;
  created_at: Date;
  deleted_at: Date | null;
}

export interface GetDisbursementsParams {
  userId?: number; // optional: the admin panel and the API list every user
  search?: string;
  status?: string;
  sort?: string;
  page: number;
  itemsPerPage: number;
  includeDeleted?: boolean; // the API (control plane) also lists cancelled rows
}

export async function getFilteredDisbursements(params: GetDisbursementsParams) {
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

  // 1. Filter by user (optional)
  if (userId) {
    conditions.push(eq(disbursements.id_user, userId));
  }

  // 2. Soft delete filter
  if (!includeDeleted) {
    conditions.push(isNull(disbursements.deleted_at));
  }

  // 3. Filter by status
  if (status && status !== "ALL") {
    conditions.push(eq(disbursements.status, status as TransactionStatus));
  }

  // 4. Search: partial match on trip_id or on the transaction UUID as text
  if (search) {
    const searchTerm = `%${search}%`;
    conditions.push(
      or(
        ilike(disbursements.trip_id, searchTerm),
        ilike(sql`${disbursements.transaction_id}::text`, searchTerm)
      )! // or() is typed as possibly undefined, but it always gets two conditions here
    );
  }

  // Combine the conditions (1=1 when there are none)
  const whereClause = conditions.length > 0 ? and(...conditions)! : sql`1=1`;

  // 5. ORDER BY from a whitelist of sort keys
  // (disbursements has no updated_at column, so only created_at and amount)
  let orderByCondition;
  switch (sort) {
    case "amount_desc": orderByCondition = desc(disbursements.amount); break;
    case "amount_asc": orderByCondition = asc(disbursements.amount); break;
    case "created_asc": orderByCondition = asc(disbursements.created_at); break;
    case "created_desc":
    default:
      orderByCondition = desc(disbursements.created_at);
      break;
  }

  // 6. Run the page query and the count in parallel
  const [data, [{ totalCount }]] = await Promise.all([
    db.select({
      transaction_id: disbursements.transaction_id,
      trip_id: disbursements.trip_id,
      clerk_id: users.id_clerk,
      amount: disbursements.amount,
      platform_fee: disbursements.platform_fee,
      status: disbursements.status,
      created_at: disbursements.created_at,
      deleted_at: disbursements.deleted_at,
    })
      .from(disbursements)
      .innerJoin(users, eq(disbursements.id_user, users.id_user))
      .where(whereClause)
      .orderBy(orderByCondition)
      .limit(itemsPerPage)
      .offset(offset),

    db.select({ totalCount: sql<number>`count(*)` })
      .from(disbursements)
      .innerJoin(users, eq(disbursements.id_user, users.id_user))
      .where(whereClause)
  ]);

  const count = Number(totalCount);
  const totalPages = Math.ceil(count / itemsPerPage);
  const hasNextPage = page < totalPages;

  // 7. Response with both shapes
  return {
    // Legacy keys (read by the pages in this repo)
    disbursements: data,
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

export async function cancelDisbursementSafely(transactionId: string): Promise<ServiceResponse> {
  try {
    return await db.transaction(async (tx) => {
      const records = await tx.select()
        .from(disbursements)
        .where(and(eq(disbursements.transaction_id, transactionId), isNull(disbursements.deleted_at)))
        .limit(1)
        .for('update');

      const record = records[0];

      if (!record) {
        return { success: false, message: "Disbursement not found or already cancelled." };
      }

      if (record.status === 'COMPLETED') {
        await tx.update(users)
          .set({
            balance: sql`${users.balance} - ${record.amount}`
          })
          .where(eq(users.id_user, record.id_user));
      }

      await tx.update(disbursements)
        .set({
          deleted_at: new Date(),
          status: 'CANCELLED'
        })
        .where(eq(disbursements.transaction_id, transactionId));

      return {
        success: true,
        message: record.status === 'COMPLETED'
          ? "Disbursement refunded successfully. The balance was deducted from the driver."
          : "Pending disbursement cancelled successfully."
      };
    });
  } catch (error) {
    console.error(`[Service Error] Failed to cancel disbursement ${transactionId}:`, error);
    return { success: false, message: "Internal error in the database while cancelling the disbursement." };
  }
}