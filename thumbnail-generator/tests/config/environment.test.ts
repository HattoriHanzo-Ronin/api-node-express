import { afterEach, describe, expect, it, vi } from "vitest";

const validEnvironment = {
    PORT: "3001",
    LOG_LEVEL: "info",
    LOG_DIRECTORY: "/tmp/thumbnail-test-logs",
    LOG_RETENTION_WEEKS: "8",
    LOG_MAX_DEPTH: "8",
    LOG_MAX_STRING_LENGTH: "2048",
    LOG_MAX_COLLECTION_ENTRIES: "50",
    LOG_CLEANUP_WEEKDAY: "1",
    LOG_CLEANUP_HOUR: "0",
    API_URL: "http://api-node-express:60004",
    THUMBNAIL_INITIAL_CONCURRENCY: "20",
    THUMBNAIL_CPU_TARGET: "80",
    THUMBNAIL_MEMORY_TARGET: "80",
    THUMBNAIL_SCHEDULER_INTERVAL: "1000",
    THUMBNAIL_MAX_OUTPUT_SIZE: "5242880",
    THUMBNAIL_MAX_PIXELS: "40000000",
    THUMBNAIL_TIMEOUT: "30000"
};

describe("environment", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    it.each([
        ["PORT", "65536"],
        ["API_URL", "invalid"],
        ["API_URL", "https://internal-api"],
        ["API_URL", "ftp://internal-api"]
    ])("rejects unusable network configuration %s: %s", async (key, value) => {
        setEnvironment({ ...validEnvironment, [key]: value });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("should load externally supplied thumbnail limits", async () => {
        setEnvironment(validEnvironment);
        const { default: ENV } = await import("../../src/config/environment.js");
        expect(ENV).toMatchObject({
            logMaxDepth: 8,
            logMaxStringLength: 2048,
            logMaxCollectionEntries: 50,
            logCleanupWeekday: 1,
            logCleanupHour: 0,

            apiUrl: validEnvironment.API_URL,
            thumbnailInitialConcurrency: 20,
            thumbnailCpuTarget: 80,
            thumbnailMemoryTarget: 80,
            thumbnailSchedulerInterval: 1_000,
            thumbnailMaxOutputSize: 5_242_880,
            thumbnailMaxPixels: 40_000_000,
            thumbnailTimeout: 30_000
        });
    });

    it("should reject a missing API URL", async () => {
        setEnvironment({ ...validEnvironment, API_URL: "" });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("should reject an invalid thumbnail configuration", async () => {
        setEnvironment({ ...validEnvironment, THUMBNAIL_CPU_TARGET: "101" });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("should reject invalid logging configuration", async () => {
        setEnvironment({ ...validEnvironment, LOG_LEVEL: "verbose" });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it.each([
        "LOG_LEVEL",
        "LOG_DIRECTORY",
        "LOG_RETENTION_WEEKS",
        "LOG_MAX_DEPTH",
        "LOG_MAX_STRING_LENGTH",
        "LOG_MAX_COLLECTION_ENTRIES",
        "LOG_CLEANUP_WEEKDAY",
        "LOG_CLEANUP_HOUR"
    ])("should require %s", async (name) => {
        setEnvironment(validEnvironment);
        vi.stubEnv(name, undefined);
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });
    it.each([
        ["LOG_MAX_DEPTH", "0"],
        ["LOG_MAX_STRING_LENGTH", ""],
        ["LOG_MAX_COLLECTION_ENTRIES", "1.5"],
        ["LOG_CLEANUP_WEEKDAY", "7"],
        ["LOG_CLEANUP_WEEKDAY", ""],
        ["LOG_CLEANUP_HOUR", "24"],
        ["LOG_CLEANUP_HOUR", ""]
    ])("rejects invalid %s: %s", async (key, value) => {
        setEnvironment({ ...validEnvironment, [key]: value });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });
});

function setEnvironment(environment: Record<string, string>): void {
    for (const [key, value] of Object.entries(environment)) {
        vi.stubEnv(key, value);
    }
}
