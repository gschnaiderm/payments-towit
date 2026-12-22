import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';
import { getPaymentsUser } from '@/db/queries/users';

// ---------------------------------------------------------------------------
// Mocks. They copy the exact Drizzle chains used by executePaymentInsertion:
//   db.select().from(payments).where(...).limit(1)     -> active payment check
//   db.insert(payments).values({...}).returning({...}) -> insert
// ---------------------------------------------------------------------------

const { mockLimit, mockValues, mockReturning } = vi.hoisted(() => ({
    mockLimit: vi.fn(),
    mockValues: vi.fn(),
    mockReturning: vi.fn(),
}));

vi.mock('@/db', () => ({
    db: {
        select: vi.fn(() => ({
            from: vi.fn(() => ({
                where: vi.fn(() => ({ limit: mockLimit })),
            })),
        })),
        insert: vi.fn(() => ({ values: mockValues })),
    },
}));

vi.mock('@/db/queries/users', () => ({
    getPaymentsUser: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MOCK_SECRET = 'test_super_secret';
process.env.INTERNAL_API_SECRET = MOCK_SECRET;

function createMockRequest(body: Record<string, unknown>, authHeader: string | null = `Bearer ${MOCK_SECRET}`) {
    const headers = new Headers();
    if (authHeader) headers.set('Authorization', authHeader);

    return new NextRequest('http://localhost:3000/api/payments', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
    });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('POST /api/payments', () => {

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(getPaymentsUser).mockResolvedValue({ userId: 99, balance: '0', is_banned: false });
        mockLimit.mockResolvedValue([]);
        mockValues.mockReturnValue({ returning: mockReturning });
    });

    it('returns 401 when the authorization header is missing', async () => {
        const req = createMockRequest({ tripId: 'TRP-123', clerkId: 'user_1', amount: 5000 }, null);

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(401);
        expect(data.code).toBe('NOT_AUTHORIZED');
    });

    it('returns 401 when the token is invalid', async () => {
        const req = createMockRequest({ tripId: 'TRP-123', clerkId: 'user_1', amount: 5000 }, 'Bearer fake_token');

        const response = await POST(req);

        expect(response.status).toBe(401);
    });

    it('returns 400 when a field is missing from the payload', async () => {
        const req = createMockRequest({ tripId: 'TRP-123', clerkId: 'user_1' });

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data.code).toBe('VALIDATION_ERROR');
        expect(data.error).toContain('Invalid payload');
    });

    it('returns 400 when the amount is 0 or negative', async () => {
        const req = createMockRequest({ tripId: 'TRP-123', clerkId: 'user_1', amount: -500 });

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(400);
        expect(data.error).toBe('The amount must be greater than 0');
    });

    it('returns 409 when the trip already has an active payment', async () => {
        mockLimit.mockResolvedValue([{ transaction_id: 'existing-tx' }]);
        const req = createMockRequest({ tripId: 'TRP-123', clerkId: 'user_1', amount: 5000 });

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(409);
        expect(data.code).toBe('ACTIVE_PAYMENT_EXISTS');
        expect(data.error).toBe('Payment already exists.');
        expect(mockValues).not.toHaveBeenCalled();
    });

    it('returns 201 and the transaction id when everything is valid', async () => {
        const mockTxId = 'uuid-successful-transaction-789';
        mockReturning.mockResolvedValue([{ transactionId: mockTxId }]);
        const req = createMockRequest({ tripId: 'TRP-123', clerkId: 'user_1', amount: 5000 });

        const response = await POST(req);
        const data = await response.json();

        expect(response.status).toBe(201);
        expect(data.message).toBe('Transaction created successfully');
        expect(data.transaction_id).toBe(mockTxId);

        expect(getPaymentsUser).toHaveBeenCalledWith('user_1');
        expect(mockValues).toHaveBeenCalledWith(expect.objectContaining({
            trip_id: 'TRP-123',
            id_user: 99,
            amount: '5000',
            status: 'PENDING',
        }));
        expect(mockReturning).toHaveBeenCalledOnce();
    });
});
