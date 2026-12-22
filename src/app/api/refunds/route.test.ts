import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';
import { getPaymentsUser } from '@/db/queries/users';
import { payments, refunds, disbursements, users } from '@/db/schema';

// ---------------------------------------------------------------------------
// Mocks. They copy the Drizzle chains used by processRefundTransaction:
//   tx.select().from(payments).where(...).for('update')  -> lock the payment
//   tx.select().from(refunds | disbursements).where(...) -> active record checks
//   tx.insert(refunds).values({...})
//   tx.update(payments | users).set({...}).where(...)
// ---------------------------------------------------------------------------

vi.mock('@/db/queries/users', () => ({
    getPaymentsUser: vi.fn(),
}));

// Rows that each table returns in the current test
let rows: { payment: object[]; refund: object[]; disbursement: object[] };

function rowsFor(table: unknown): object[] {
    if (table === payments) return rows.payment;
    if (table === refunds) return rows.refund;
    if (table === disbursements) return rows.disbursement;
    throw new Error('Unexpected table in select()');
}

// The result of `.where()` can be awaited directly or end in `.for('update')` / `.limit(n)`
function whereResult(result: object[]) {
    return Object.assign(Promise.resolve(result), {
        for: vi.fn(() => Promise.resolve(result)),
        limit: vi.fn(() => Promise.resolve(result)),
    });
}

const mockInsertValues = vi.fn();

const mockTx = {
    select: vi.fn(() => ({
        from: vi.fn((table: unknown) => ({
            where: vi.fn(() => whereResult(rowsFor(table))),
        })),
    })),
    insert: vi.fn(() => ({ values: mockInsertValues })),
    update: vi.fn(() => ({
        set: vi.fn(() => ({ where: vi.fn(() => Promise.resolve()) })),
    })),
};

vi.mock('@/db', () => ({
    db: {
        transaction: vi.fn(async (callback: (tx: typeof mockTx) => unknown) => callback(mockTx)),
    },
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MOCK_SECRET = 'test_super_secret';
process.env.INTERNAL_API_SECRET = MOCK_SECRET;

function createMockRequest(body: Record<string, unknown>, authHeader: string | null = `Bearer ${MOCK_SECRET}`) {
    const headers = new Headers();
    if (authHeader) headers.set('Authorization', authHeader);

    return new NextRequest('http://localhost:3000/api/refunds', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    });
}

const validBody = { tripId: 't_1', clerkId: 'c_1', refundType: 'TOTAL' };

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('POST /api/refunds', () => {

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getPaymentsUser).mockResolvedValue({ userId: 1, balance: '100.00', is_banned: false });
        rows = { payment: [], refund: [], disbursement: [] };
        mockInsertValues.mockResolvedValue(undefined);
    });

    // --- Authentication and payload validation ---

    it('returns 401 with the shared error shape when the authorization header is invalid', async () => {
        const req = createMockRequest(validBody, 'Bearer invalid_token');

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(401);
        expect(data.code).toBe('NOT_AUTHORIZED');
        expect(data.error).toEqual(expect.any(String));
    });

    it('returns 400 when refundType is not TOTAL or PARTIAL', async () => {
        const req = createMockRequest({ ...validBody, refundType: 'INVALID' });

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data.code).toBe('VALIDATION_ERROR');
        expect(data.error).toContain("must be 'TOTAL' or 'PARTIAL'");
    });

    // --- Payment state machine ---

    it('returns 404 when the trip has no active payment', async () => {
        const req = createMockRequest(validBody);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(404);
        expect(data.code).toBe('PAYMENT_NOT_FOUND');
    });

    it('PENDING payment: cancels it (200) without creating a refund or changing a balance', async () => {
        rows.payment = [{ transaction_id: 'tx_123', status: 'PENDING', amount: '5000' }];
        const req = createMockRequest(validBody);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(200);
        expect(data.message).toContain('Payment was pending and has been cancelled');
        expect(mockTx.update).toHaveBeenCalledTimes(1);
        expect(mockTx.update).toHaveBeenCalledWith(payments);
        expect(mockTx.insert).not.toHaveBeenCalled();
    });

    it('COMPLETED payment: returns 409 when the trip already has an active refund', async () => {
        rows.payment = [{ transaction_id: 'tx_123', status: 'COMPLETED', amount: '5000' }];
        rows.refund = [{ trip_id: 't_1' }];
        const req = createMockRequest(validBody);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(409);
        expect(data.code).toBe('ACTIVE_REFUND_EXISTS');
        expect(data.error).toBe('Refund already processed for this trip.');
        expect(mockTx.insert).not.toHaveBeenCalled();
    });

    it('COMPLETED payment: returns 409 when the trip already has an active disbursement', async () => {
        rows.payment = [{ transaction_id: 'tx_123', status: 'COMPLETED', amount: '5000' }];
        rows.disbursement = [{ trip_id: 't_1' }];
        const req = createMockRequest(validBody);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(409);
        expect(data.code).toBe('ACTIVE_DISBURSEMENT_EXISTS');
        expect(mockTx.insert).not.toHaveBeenCalled();
    });

    it('COMPLETED payment: creates the refund (201) and credits the balance, leaving the payment status alone', async () => {
        rows.payment = [{ transaction_id: 'tx_123', status: 'COMPLETED', amount: '5000' }];
        const req = createMockRequest({ ...validBody, refundType: 'PARTIAL' });

        const response = await POST(req);

        expect(response.status).toBe(201);
        expect(mockTx.insert).toHaveBeenCalledTimes(1);
        expect(mockTx.insert).toHaveBeenCalledWith(refunds);
        expect(mockInsertValues).toHaveBeenCalledWith(expect.objectContaining({
            trip_id: 't_1',
            id_user: 1,
            amount: '5000',
            refund_type: 'PARTIAL',
            status: 'COMPLETED',
        }));
        // Only the balance changes: refunds are separate records and don't change the payment's status
        expect(mockTx.update).toHaveBeenCalledTimes(1);
        expect(mockTx.update).toHaveBeenCalledWith(users);
    });

    it('returns 400 when the payment is in a status that cannot be refunded', async () => {
        rows.payment = [{ transaction_id: 'tx_123', status: 'FAILED', amount: '5000' }];
        const req = createMockRequest(validBody);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data.code).toBe('SERVER_ACTION_ERROR');
        expect(mockTx.insert).not.toHaveBeenCalled();
    });
});
