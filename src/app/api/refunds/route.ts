import { NextRequest, NextResponse } from "next/server";
import { getPaymentsUser } from "@/db/queries/users";
import { getFilteredRefunds, GetRefundsParams, processRefundTransaction } from "@/services/refund.service";
import { authenticateRequest } from "@/app/lib/auth";

interface RefundPayload {
    tripId: string;
    clerkId: string;
    refundType: "TOTAL" | "PARTIAL";
}

export async function POST(req: NextRequest) {
    try {
        const authError = authenticateRequest(req);
        if (authError) return authError;

        const body = await req.json();
        const payloadError = validateRefundPayload(body);
        if (payloadError) return payloadError;
        const { tripId, clerkId, refundType } = body as RefundPayload;

        const user = await getPaymentsUser(clerkId);
        if (!user) {
            return NextResponse.json({ error: "User not found.", code: "NOT_FOUND" }, { status: 404 });
        }

        if (user.is_banned) {
            return NextResponse.json({ error: "User is banned from receiving refunds", code: "USER_BANNED" }, { status: 403 });
        }

        // Business logic and state management
        const result = await processRefundTransaction(user.userId, tripId, refundType);

        return NextResponse.json(result.body, { status: result.status });

    } catch (error) {
        console.error("Critical error in /api/refunds:", error);
        return NextResponse.json({ error: "Internal server error", code: "SERVER_ERROR" }, { status: 500 });
    }
}

export async function GET(req: NextRequest) {
    try {
        // 1. Service-to-service authentication (API key)
        const authError = authenticateRequest(req);
        if (authError) return authError;

        // 2. Read the query parameters
        const { searchParams } = new URL(req.url);

        const params: GetRefundsParams = {
            page: Number(searchParams.get("page")) || 1,
            itemsPerPage: Number(searchParams.get("limit")) || 25,
            search: searchParams.get("search") || undefined,
            status: searchParams.get("status") || undefined,
            sort: searchParams.get("sort") || undefined,
            includeDeleted: true,
        };

        // 3. Query through the service layer
        const result = await getFilteredRefunds(params);

        return NextResponse.json(result, { status: 200 });

    } catch (error) {
        console.error("[GET /api/refunds] Internal error:", error);
        return NextResponse.json(
            { error: "Internal server error while listing refunds.", code: "SERVER_ERROR" },
            { status: 500 }
        );
    }
}

function validateRefundPayload(payload: Partial<RefundPayload>): NextResponse | null {
    const { tripId, clerkId, refundType } = payload;

    if (!tripId || typeof tripId !== "string" || !clerkId || typeof clerkId !== "string") {
        return NextResponse.json(
            { error: "Invalid payload. 'tripId' and 'clerkId' must be provided as strings.", code: "VALIDATION_ERROR" },
            { status: 400 }
        );
    }

    if (!refundType || !["TOTAL", "PARTIAL"].includes(refundType)) {
        return NextResponse.json(
            { error: "Invalid payload. 'refundType' must be 'TOTAL' or 'PARTIAL'.", code: "VALIDATION_ERROR" },
            { status: 400 }
        );
    }

    return null;
}
