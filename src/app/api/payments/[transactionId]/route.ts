import { NextRequest, NextResponse } from "next/server";
import { cancelPaymentSafely } from "@/services/payment.service";
import { authenticateRequest } from "@/app/lib/auth";

// Dynamic route params (a Promise in Next.js 16)
interface RouteContext {
    params: Promise<{
        transactionId: string;
    }>;
}

export async function DELETE(req: NextRequest, context: RouteContext) {
    try {
        // 1. Service-to-service authentication (API key)
        const authError = authenticateRequest(req);
        if (authError) return authError;

        // 2. Validate the route params
        const { transactionId } = await context.params;
        if (!transactionId) {
            return NextResponse.json(
                { error: "TransactionId is required in request", code: "VALIDATION_ERROR" },
                { status: 400 } // Bad Request
            );
        }

        // 3. Business logic (shared with the admin Server Action)
        const result = await cancelPaymentSafely(transactionId);

        // 4. Map the service result to an HTTP status
        if (result.success) {
            return NextResponse.json(
                { message: result.message },
                { status: 200 } // OK
            );
        }

        // Expected business errors
        switch (result.errorCode) {
            case "PAYMENT_NOT_FOUND":
                return NextResponse.json(
                    { error: result.message, code: result.errorCode },
                    { status: 404 } // Not Found
                );

            case "ACTIVE_DISBURSEMENT_EXISTS":
            case "ACTIVE_REFUND_EXISTS":
                return NextResponse.json(
                    { error: result.message, code: result.errorCode },
                    { status: 409 } // Conflict: the current state of the trip blocks the action
                );

            case "DATABASE_ERROR":
                return NextResponse.json(
                    { error: result.message, code: result.errorCode },
                    { status: 500 } // Internal Server Error
                );

            default:
                // Fallback for unmapped codes
                return NextResponse.json(
                    { error: result.message || "Unknown error processing the request", code: "UNKNOWN_ERROR" },
                    { status: 400 }
                );
        }

    } catch (error) {
        // 5. Unexpected errors (for example, the database is down)
        console.error("[DELETE /api/payments] Unexpected error:", error);
        return NextResponse.json(
            { error: "Internal server error.", code: "SERVER_ERROR" },
            { status: 500 }
        );
    }
}
