/**
 * Public base URL of this service, without a trailing slash. Mercado Pago uses it for
 * the webhook `notification_url` and the checkout `back_urls`.
 *
 * `APP_URL` wins when it is set (a local tunnel, or a custom domain). Otherwise it falls
 * back to the URL Vercel injects for the current environment: the production domain in
 * Production, and the stable branch URL in Preview.
 */
export function getAppUrl(): string {
    const explicitUrl = process.env.APP_URL;
    if (explicitUrl) return explicitUrl.replace(/\/+$/, "");

    const vercelHost =
        process.env.VERCEL_ENV === "production"
            ? process.env.VERCEL_PROJECT_PRODUCTION_URL
            : process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL;
    if (vercelHost) return `https://${vercelHost}`;

    throw new Error("APP_URL is not set and no Vercel deployment URL is available");
}
