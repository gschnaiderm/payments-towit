// Seeds a development database with a small, consistent set of transactions.
//
//   pnpm db:seed            # refuses to run if the database already has other payments
//   pnpm db:seed --force    # seeds anyway
//
// Run it against a development database only, after `pnpm db:migrate`. It creates (or reuses)
// two users, a customer and a driver, identified by the Clerk ids in SEED_CUSTOMER_CLERK_ID and
// SEED_DRIVER_CLERK_ID. Use the ids of your Clerk test users to see the data in the UI.
//
// The data follows the same rules as the API: one payment per trip, refunds and disbursements
// only for COMPLETED payments and never both on the same trip, and balances updated in SQL in
// the same transaction as the record that causes the change.
import { config } from "dotenv";
import { count, eq, like, notLike, sql } from "drizzle-orm";
import { users, payments, refunds, disbursements } from "./schema";

config({ path: ".env.local" });

const SEED_TRIP_PREFIX = "SEED-";
const PLATFORM_FEE_PERCENTAGE = 15;

interface SeedTrip {
    status: "PENDING" | "COMPLETED" | "FAILED" | "CANCELLED";
    amountCents: number;
    outcome?: "refund" | "disbursement"; // only for COMPLETED payments
    daysAgo: number;
}

const TRIPS: SeedTrip[] = [
    { status: "COMPLETED", amountCents: 1_500_050, outcome: "disbursement", daysAgo: 20 },
    { status: "COMPLETED", amountCents: 2_300_000, outcome: "disbursement", daysAgo: 18 },
    { status: "COMPLETED", amountCents: 980_000, outcome: "refund", daysAgo: 15 },
    { status: "COMPLETED", amountCents: 1_250_000, daysAgo: 12 }, // paid; not disbursed or refunded yet
    { status: "FAILED", amountCents: 1_100_000, daysAgo: 10 },
    { status: "CANCELLED", amountCents: 870_000, daysAgo: 8 }, // cancelled by an admin (soft-deleted)
    { status: "PENDING", amountCents: 1_420_000, daysAgo: 2 },
    { status: "PENDING", amountCents: 3_150_000, daysAgo: 0 },
];

// Integer cents to the "12345.67" string that numeric(12,2) columns take
function toMoney(cents: number): string {
    return `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

function daysAgo(days: number): Date {
    return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

async function main() {
    const force = process.argv.includes("--force");

    // Imported here, after loading .env.local: src/db/index.ts reads DATABASE_URL when it loads
    const { db } = await import("./index");
    const { getPaymentsUser } = await import("./queries/users");

    const [{ value: otherPayments }] = await db.select({ value: count() })
        .from(payments)
        .where(notLike(payments.trip_id, `${SEED_TRIP_PREFIX}%`));

    if (otherPayments > 0 && !force) {
        console.error(`This database already has ${otherPayments} payments that the seed didn't create.`);
        console.error("Refusing to add test data to it. Use a development database, or pass --force.");
        return 1;
    }

    const [{ value: seededPayments }] = await db.select({ value: count() })
        .from(payments)
        .where(like(payments.trip_id, `${SEED_TRIP_PREFIX}%`));

    if (seededPayments > 0) {
        console.log("The database is already seeded. Nothing to do.");
        return 0;
    }

    const customer = await getPaymentsUser(process.env.SEED_CUSTOMER_CLERK_ID || "user_seed_customer");
    const driver = await getPaymentsUser(process.env.SEED_DRIVER_CLERK_ID || "user_seed_driver");
    if (!customer || !driver) throw new Error("Could not create the seed users");

    await db.transaction(async (tx) => {
        let customerCreditCents = 0;
        let driverCreditCents = 0;

        for (const [index, trip] of TRIPS.entries()) {
            const number = String(index + 1).padStart(4, "0");
            const tripId = `${SEED_TRIP_PREFIX}${number}`;
            const createdAt = daysAgo(trip.daysAgo);
            const reachedMercadoPago = trip.status === "COMPLETED" || trip.status === "FAILED";

            await tx.insert(payments).values({
                trip_id: tripId,
                id_user: customer.userId,
                amount: toMoney(trip.amountCents),
                external_id: reachedMercadoPago ? `SEED-MP-${number}` : null,
                status: trip.status,
                created_at: createdAt,
                updated_at: createdAt,
                deleted_at: trip.status === "CANCELLED" ? createdAt : null,
            });

            if (trip.outcome === "refund") {
                await tx.insert(refunds).values({
                    trip_id: tripId,
                    id_user: customer.userId,
                    amount: toMoney(trip.amountCents),
                    refund_type: "TOTAL",
                    status: "COMPLETED",
                    created_at: createdAt,
                });
                customerCreditCents += trip.amountCents;
            }

            if (trip.outcome === "disbursement") {
                // fee + net always adds up to the payment amount
                const feeCents = Math.round((trip.amountCents * PLATFORM_FEE_PERCENTAGE) / 100);
                const netCents = trip.amountCents - feeCents;

                await tx.insert(disbursements).values({
                    trip_id: tripId,
                    id_user: driver.userId,
                    amount: toMoney(netCents),
                    platform_fee: toMoney(feeCents),
                    status: "COMPLETED",
                    created_at: createdAt,
                });
                driverCreditCents += netCents;
            }
        }

        await tx.update(users)
            .set({ balance: sql`${users.balance} + ${toMoney(customerCreditCents)}` })
            .where(eq(users.id_user, customer.userId));

        await tx.update(users)
            .set({ balance: sql`${users.balance} + ${toMoney(driverCreditCents)}` })
            .where(eq(users.id_user, driver.userId));
    });

    console.log(`Seeded ${TRIPS.length} trips for customer #${customer.userId} and driver #${driver.userId}.`);
    return 0;
}

// Exit explicitly: the database pool would otherwise keep the process alive
main()
    .then((code) => process.exit(code))
    .catch((error) => {
        console.error("Seed failed:", error);
        process.exit(1);
    });
