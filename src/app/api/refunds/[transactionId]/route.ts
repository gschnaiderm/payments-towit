import { NextRequest, NextResponse } from "next/server";
import { cancelRefundSafely } from "@/services/refund.service";
import { authenticateRequest } from "@/app/lib/auth";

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

        // 3. Business logic
        const result = await cancelRefundSafely(transactionId);

        // 4. Map the service result to an HTTP status
        if (result.success) {
            return NextResponse.json(
                { message: result.message },
                { status: 200 } // OK
            );
        }

        // The status is inferred from the text of the service's message, so rewording a message can change the status
        const errorMessage = result.message?.toLowerCase() || "";

        if (errorMessage.includes("not found")) {
            return NextResponse.json(
                { error: result.message, code: "REFUND_NOT_FOUND" },
                { status: 404 } // Not Found
            );
        }

        if (errorMessage.includes("database") || errorMessage.includes("internal")) {
            return NextResponse.json(
                { error: result.message, code: "DATABASE_ERROR" },
                { status: 500 } // Internal Server Error
            );
        }

        // Fallback for other business errors
        return NextResponse.json(
            { error: result.message || "Could not cancel the refund.", code: "UNKNOWN_ERROR" },
            { status: 400 }
        );

    } catch (error) {
        console.error("[DELETE /api/refunds] Unexpected error:", error);
        return NextResponse.json(
            { error: "Internal server error.", code: "SERVER_ERROR" },
            { status: 500 }
        );
    }
}
