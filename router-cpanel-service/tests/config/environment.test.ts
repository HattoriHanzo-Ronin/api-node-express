import { afterEach, describe, expect, it, vi } from "vitest";

const validEnvironment = {
    PORT: "3001",
    LOG_LEVEL: "info",
    LOG_DIRECTORY: "/tmp/router-cpanel-test-logs",
    LOG_RETENTION_WEEKS: "8",
    LOG_MAX_DEPTH: "8",
    LOG_MAX_STRING_LENGTH: "2048",
    LOG_MAX_COLLECTION_ENTRIES: "50",
    LOG_CLEANUP_WEEKDAY: "1",
    LOG_CLEANUP_HOUR: "0",
    PUBLIC_URL: "https://router-cpanel.example",
    CHROME_PATH: "/usr/bin/chromium",
    DISPLAY_BASE: "100",
    VNC_PORT_BASE: "5900",
    MAX_ACTIVE_USERS: "10",
    MAX_SESSIONS_PER_USER: "1",
    MAX_VNC_CONNECTIONS_PER_SESSION: "1",
    SESSION_INACTIVITY_TIMEOUT: "600000",
    RESOURCE_REPORT_HOUR: "23",
    JWT_ACCESS_TOKEN_EXPIRES_IN: "30min"
};

describe("environment", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    it.each([
        ["PORT", "65536"],
        ["VNC_PORT_BASE", "65536"],
        ["PUBLIC_URL", "invalid"],
        ["PUBLIC_URL", "file:///tmp/panel"]
    ])("rejects unusable network configuration %s: %s", async (key, value) => {
        setEnvironment({ ...validEnvironment, [key]: value });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("should load externally supplied session limits", async () => {
        setEnvironment(validEnvironment);
        const { default: ENV } = await import("../../src/config/environment.js");
        expect(ENV).toMatchObject({
            logMaxDepth: 8,
            logMaxStringLength: 2048,
            logMaxCollectionEntries: 50,
            logCleanupWeekday: 1,
            logCleanupHour: 0,

            publicUrl: validEnvironment.PUBLIC_URL,
            chromePath: validEnvironment.CHROME_PATH,
            jwtAccessTokenExpiresIn: validEnvironment.JWT_ACCESS_TOKEN_EXPIRES_IN,
            maxActiveUsers: 10,
            maxSessionsPerUser: 1,
            maxVncConnectionsPerSession: 1,
            sessionInactivityTimeout: 600_000
        });
    });

    it.each(["PUBLIC_URL", "CHROME_PATH", "JWT_ACCESS_TOKEN_EXPIRES_IN"])("should reject a missing %s", async (key) => {
        setEnvironment({ ...validEnvironment, [key]: "" });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("should reject an invalid token expiration", async () => {
        setEnvironment({ ...validEnvironment, JWT_ACCESS_TOKEN_EXPIRES_IN: "invalid" });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it.each([
        "LOG_LEVEL",
        "LOG_DIRECTORY",
        "LOG_RETENTION_WEEKS",
        "RESOURCE_REPORT_HOUR",
        "LOG_MAX_DEPTH",
        "LOG_MAX_STRING_LENGTH",
        "LOG_MAX_COLLECTION_ENTRIES",
        "LOG_CLEANUP_WEEKDAY",
        "LOG_CLEANUP_HOUR"
    ])("should require %s", async (key) => {
        setEnvironment(validEnvironment);
        vi.stubEnv(key, undefined);
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("should reject an invalid logging level", async () => {
        setEnvironment({ ...validEnvironment, LOG_LEVEL: "verbose" });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it.each(["", "24", "-1", "1.5", "invalid"])("should reject an invalid resource report hour %s", async (hour) => {
        setEnvironment({ ...validEnvironment, RESOURCE_REPORT_HOUR: hour });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("should accept midnight as the resource report hour", async () => {
        setEnvironment({ ...validEnvironment, RESOURCE_REPORT_HOUR: "0" });
        const { default: ENV } = await import("../../src/config/environment.js");
        expect(ENV.resourceReportHour).toBe(0);
    });

    it("should reject a missing per-user session limit", async () => {
        setEnvironment({ ...validEnvironment, MAX_SESSIONS_PER_USER: "" });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("should reject a missing VNC connection limit", async () => {
        setEnvironment({ ...validEnvironment, MAX_VNC_CONNECTIONS_PER_SESSION: "" });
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
