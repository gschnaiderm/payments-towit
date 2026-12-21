# API examples (curl)

Set the base URL and the internal API key in your shell first. Never paste the real key into this file.

```bash
export BASE_URL="http://localhost:3000"          # or the deployment URL
export INTERNAL_API_SECRET="<your key>"          # same value as INTERNAL_API_SECRET in .env.local
```

## Create a payment

```bash
curl -X POST "$BASE_URL/api/payments" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $INTERNAL_API_SECRET" \
  -d '{
    "tripId": "TRP-TEST-005",
    "clerkId": "CLERK_ID",
    "amount": 15000.50
  }'
```

## Create a refund

```bash
curl -X POST "$BASE_URL/api/refunds" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $INTERNAL_API_SECRET" \
  -d '{
    "tripId": "TRP-TEST-005",
    "clerkId": "CLERK_ID",
    "refundType": "TOTAL"
  }'
```

## Create a disbursement

```bash
curl -X POST "$BASE_URL/api/disbursements" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $INTERNAL_API_SECRET" \
  -d '{
    "tripId": "TRP-TEST-005",
    "clerkId": "CLERK_ID",
    "feePercentage": 15
  }'
```
