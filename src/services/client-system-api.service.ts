interface ClientWebhookPayload {
    tripId: string;
    status: "COMPLETED" | "FAILED" | "CANCELLED" | "REFUNDED" | "PENDING";
}

export async function notifyClientTransactionStatus(payload: ClientWebhookPayload): Promise<boolean> {
    
    const CLIENT_SYSTEM_API_URL = process.env.CUSTOMER_SYSTEM_URL;

    if (!CLIENT_SYSTEM_API_URL) {
        // Mock mode: without CUSTOMER_SYSTEM_URL, notifications are only logged
        await new Promise(resolve => setTimeout(resolve, 300));
        console.log(`[MOCK CLIENT SYSTEM API] Payload:`, payload);

        return true;
    }

    // Outbound key, separate from INTERNAL_API_SECRET (the key other services use to call us)
    const CLIENT_SYSTEM_API_KEY = process.env.CUSTOMER_SYSTEM_API_KEY;

    if (!CLIENT_SYSTEM_API_KEY) {
        console.error(`[CLIENT SYSTEM API ERROR] CUSTOMER_SYSTEM_URL is set but CUSTOMER_SYSTEM_API_KEY is not`);
        return false;
    }

    try {
        const response = await fetch(`${CLIENT_SYSTEM_API_URL}/api/customer/trips/${payload.tripId}/payment-confirmation`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Api-Key': CLIENT_SYSTEM_API_KEY
            },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            console.error(`[CLIENT SYSTEM API ERROR] Status: ${response.status}, Response: ${await response.text()}`);
            return false;
        }

        console.log(`[CLIENT SYSTEM API] Successfully notified Client System for trip ${payload.tripId} with status ${payload.status}`);

        return true;
    } catch (error) {
        console.error(`[CLIENT SYSTEM API FATAL] Failed to notify Client System:`, error);
        return false;
    }
}