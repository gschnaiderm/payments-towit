import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';

// Routes that don't need a Clerk session. /api/* is public because every API route
// authenticates itself: with the internal API key, or with Mercado Pago's signature (webhook).
const isPublicRoute = createRouteMatcher(['/', '/api/(.*)']);

export default clerkMiddleware(async (auth, req) => {
    if (!isPublicRoute(req)) {
        await auth.protect();
    }

});

export const config = {
  matcher: [
    // Skip Next.js internals and static files (images, CSS, etc.)
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    // Always run for API routes
    '/(api|trpc)(.*)',
  ],
};