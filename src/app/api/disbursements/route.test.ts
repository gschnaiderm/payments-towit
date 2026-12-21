import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';
import { getPaymentsUser } from '@/db/queries/users';
import { db } from '@/db';
import { payments, refunds, disbursements, users } from '@/db/schema';

// ---------------------------------------------------------------------------
// Mocks. They copy the Drizzle chains used by executeDisbursementTransaction:
//   tx.select().from(payments).where(...).for('update')           -> lock the payment
//   tx.select().from(disbursements | refunds).where(...).limit(1) -> active record checks
//   tx.insert(disbursements).values({...})
//   tx.update(users).set({...}).where(...)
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

    return new NextRequest('http://localhost:3000/api/disbursements', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    });
}

const validBody = { clerkId: 'c_1', tripId: 't_1', feePercentage: 15 };

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('POST /api/disbursements', () => {

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getPaymentsUser).mockResolvedValue({ userId: 1, balance: '100.00', is_banned: false });
        rows = { payment: [], refund: [], disbursement: [] };
        mockInsertValues.mockResolvedValue(undefined);
    });

    // --- Authentication and payload validation ---

    it('returns 401 when the authorization header is missing', async () => {
        const req = createMockRequest(validBody, null);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(401);
        expect(data.code).toBe('NOT_AUTHORIZED');
    });

    it('returns 400 when a required field is missing', async () => {
        const req = createMockRequest({ clerkId: 'c_1', tripId: 't_1' });

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data.code).toBe('VALIDATION_ERROR');
        expect(data.error).toBe('Missing required parameters');
    });

    it('returns 400 when the fee percentage is out of range', async () => {
        const req = createMockRequest({ ...validBody, feePercentage: 150 });

        const response = await POST(req);

        expect(response.status).toBe(400);
    });

    // --- Business rules ---

    it('returns 404 when the driver is not found', async () => {
        vi.mocked(getPaymentsUser).mockResolvedValue(null);
        const req = createMockRequest({ ...validBody, clerkId: 'c_ghost' });

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(404);
        expect(data.error).toBe('Driver not found in database');
    });

    it('returns 404 when the trip has no active payment', async () => {
        const req = createMockRequest(validBody);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(404);
        expect(data.error).toBe('Trip payment not found');
    });

    it('returns 400 when the payment exists but is not COMPLETED', async () => {
        rows.payment = [{ amount: '5000', status: 'PENDING' }];
        const req = createMockRequest(validBody);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data.error).toContain('Cannot disburse. Payment status is PENDING');
        expect(mockTx.insert).not.toHaveBeenCalled();
    });

    it('returns 409 when the trip already has an active refund', async () => {
        rows.payment = [{ amount: '5000', status: 'COMPLETED' }];
        rows.refund = [{ trip_id: 't_1' }];
        const req = createMockRequest(validBody);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(409);
        expect(data.code).toBe('ACTIVE_REFUND_EXISTS');
        expect(mockTx.insert).not.toHaveBeenCalled();
    });

    it('returns 409 when the insert hits the unique index (23505)', async () => {
        vi.mocked(db.transaction).mockRejectedValueOnce({ code: '23505' });
        const req = createMockRequest(validBody);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(409);
        expect(data.code).toBe('ACTIVE_DISBURSEMENT_EXISTS');
        expect(data.error).toBe('Conflict: The trip has already been disbursed.');
    });

    it('creates the disbursement (201) and credits the net amount to the driver', async () => {
        rows.payment = [{ amount: '5000', status: 'COMPLETED' }];
        const req = createMockRequest(validBody);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(201);
        expect(data.message).toBe('Disbursement successful');

        // 15% of 5000: fee 750.00, net 4250.00
        expect(mockTx.insert).toHaveBeenCalledWith(disbursements);
        expect(mockInsertValues).toHaveBeenCalledWith(expect.objectContaining({
            trip_id: 't_1',
            id_user: 1,
            amount: '4250.00',
            platform_fee: '750.00',
            status: 'COMPLETED',
        }));
        // Only the driver's balance changes: disbursements don't change the payment's status
        expect(mockTx.update).toHaveBeenCalledTimes(1);
        expect(mockTx.update).toHaveBeenCalledWith(users);
    });
});
