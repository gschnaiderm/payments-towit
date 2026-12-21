import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAppUrl } from "./app-url";

const URL_VARS = [
    "APP_URL",
    "VERCEL_ENV",
    "VERCEL_PROJECT_PRODUCTION_URL",
    "VERCEL_BRANCH_URL",
    "VERCEL_URL",
] as const;

describe("getAppUrl", () => {
    beforeEach(() => {
        // Start every test from a clean environment, even when run inside a Vercel build
        for (const name of URL_VARS) vi.stubEnv(name, "");
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("uses APP_URL when it is set, without a trailing slash", () => {
        vi.stubEnv("APP_URL", "https://my-tunnel.example.com/");
        vi.stubEnv("VERCEL_ENV", "production");
        vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "payments.vercel.app");

        expect(getAppUrl()).toBe("https://my-tunnel.example.com");
    });

    it("uses the production domain in Vercel Production", () => {
        vi.stubEnv("VERCEL_ENV", "production");
        vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "payments.vercel.app");
        vi.stubEnv("VERCEL_URL", "payments-abc123.vercel.app");

        expect(getAppUrl()).toBe("https://payments.vercel.app");
    });

    it("uses the branch URL in Vercel Preview", () => {
        vi.stubEnv("VERCEL_ENV", "preview");
        vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "payments.vercel.app");
        vi.stubEnv("VERCEL_BRANCH_URL", "payments-git-dev.vercel.app");
        vi.stubEnv("VERCEL_URL", "payments-abc123.vercel.app");

        expect(getAppUrl()).toBe("https://payments-git-dev.vercel.app");
    });

    it("falls back to the deployment URL when there is no branch URL", () => {
        vi.stubEnv("VERCEL_ENV", "preview");
        vi.stubEnv("VERCEL_URL", "payments-abc123.vercel.app");

        expect(getAppUrl()).toBe("https://payments-abc123.vercel.app");
    });

    it("throws when no URL is available", () => {
        expect(() => getAppUrl()).toThrow("APP_URL is not set");
    });
});
