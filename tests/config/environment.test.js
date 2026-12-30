import { afterEach, describe, expect, it, vi } from "vitest";

const validEnvironment = {
    PORT: "59998",
    LOG_LEVEL: "info",
    LOG_DIRECTORY: "/tmp/api-test-logs",
    LOG_SERVICES_DIRECTORY: "/tmp/service-test-logs",
    LOG_RETENTION_WEEKS: "8",
    SFTP_MONITOR_EVENT_WINDOW: "1000",
    SFTP_MONITOR_EVENT_RETENTION: "30000",
    SFTP_MONITOR_MAX_EVENTS: "1000",
    SFTP_MONITOR_MAX_MESSAGE_BYTES: "65536",
    SFTP_MONITOR_PROBE_TIMEOUT: "1000",
    LOG_CLEANUP_WEEKDAY: "1",
    LOG_CLEANUP_HOUR: "0",
    THUMBNAIL_GENERATOR_URL: "http://thumbnail-generator:3000",
    ROUTER_CPANEL_SERVICE_URL: "http://router-cpanel-service:3000",
    HOSTDB: "postgres",
    PORTDB: "5432",
    USERDB: "api",
    DB: "api",
    HOSTFTP: "ftp",
    PORTFTP: "22",
    SFTP_MONITOR_SOCKET: "/run/sftp-monitor/monitor.unix",
    FTP_MAX_CONNECTIONS: "100",
    FTP_MAX_TRANSFERS: "16",
    FTP_IDLE_TIMEOUT: "900000",
    FTP_SCALE_WAIT: "5000",
    PROTECTED_USERS: "",
    FTP_WATCHER_POOL_MIN: "1",
    FTP_WATCHER_POOL_MAX: "1",
    FTP_INTERACTIVE_POOL_MIN: "1",
    FTP_INTERACTIVE_POOL_MAX: "1",
    FTP_THUMBNAIL_POOL_MIN: "0",
    FTP_THUMBNAIL_POOL_MAX: "1",
    FTP_TRANSFER_POOL_MIN: "1",
    FTP_TRANSFER_POOL_MAX: "4",
    FTP_MEDIA_SESSION_TIMEOUT: "60000",
    FTP_TRANSFER_SESSION_TIMEOUT: "1800000",
    FTP_MAX_UPLOAD_CHUNK_SIZE: "0",
    FTP_DOWNLOAD_READ_BUFFER_SIZE: "10485760",
    FTP_UPLOAD_WRITE_BUFFER_SIZE: "52428800",
    FTP_MAX_THUMBNAIL_SIZE: "5242880",
    FTP_DIRECTORY_CHECK_TIMEOUT: "5000",
    MEMORY_CACHE_MAX_SIZE: "2147483648",
    MEMORY_CACHE_MAX_SIZE_PER_OWNER: "419430400",
    MEMORY_CACHE_INACTIVITY_TIMEOUT: "600000",
    DIRECTORY_CACHE_INACTIVITY_TIMEOUT: "600000",
    JWT_ACCESS_TOKEN_EXPIRES_IN: "30min",
    JWT_REFRESH_TOKEN_EXPIRES_IN: "60d",
    SOCKET_MAX_CONNECTIONS: "300",
    SOCKET_MAX_CONNECTIONS_PER_USER: "3",
    SOCKET_SESSION_INACTIVITY_TIMEOUT: "900000",
    SOCKET_PING_TIMEOUT: "5000",
    CHROME_PATH: "/usr/bin/chromium"
};

describe("environment", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    it.each([
        ["PORT", "65536"],
        ["PORTDB", "65536"],
        ["PORTFTP", "65536"],
        ["THUMBNAIL_GENERATOR_URL", "invalid"],
        ["THUMBNAIL_GENERATOR_URL", "ftp://internal-api"],
        ["ROUTER_CPANEL_SERVICE_URL", "file:///tmp/panel"]
    ])("rejects unusable network configuration %s: %s", async (key, value) => {
        setEnvironment({ ...validEnvironment, [key]: value });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("should load externally supplied runtime configuration", async () => {
        setEnvironment(validEnvironment);
        const { default: ENV } = await import("../../src/config/environment.js");
        expect(ENV).toMatchObject({
            ftpThumbnailPoolMin: 0,
            ftpThumbnailPoolMax: 1,
            ftpMaxUploadChunkSize: 0,
            ftpDownloadReadBufferSize: 10485760,
            ftpUploadWriteBufferSize: 52428800,
            ftpTransferPoolMax: 4,
            jwtAccessTokenExpiresIn: "30min",
            memoryCacheMaxSize: 2147483648,
            routerCpanelServiceUrl: "http://router-cpanel-service:3000",
            sftpMonitorSocket: "/run/sftp-monitor/monitor.unix",
            sftpMonitorEventWindow: 1000,
            sftpMonitorEventRetention: 30000,
            sftpMonitorMaxEvents: 1000,
            sftpMonitorMaxMessageBytes: 65536,
            sftpMonitorProbeTimeout: 1000,
            logServicesDirectory: "/tmp/service-test-logs",
            logCleanupWeekday: 1,
            logCleanupHour: 0,
            socketMaxConnectionsPerUser: 3
        });
    });

    it("should reject missing runtime configuration", async () => {
        setEnvironment({ ...validEnvironment, MEMORY_CACHE_MAX_SIZE: "" });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it.each([
        "LOG_LEVEL",
        "LOG_DIRECTORY",
        "LOG_SERVICES_DIRECTORY",
        "LOG_RETENTION_WEEKS",
        "SFTP_MONITOR_EVENT_WINDOW",
        "SFTP_MONITOR_EVENT_RETENTION",
        "SFTP_MONITOR_MAX_EVENTS",
        "SFTP_MONITOR_MAX_MESSAGE_BYTES",
        "SFTP_MONITOR_PROBE_TIMEOUT",
        "FTP_DOWNLOAD_READ_BUFFER_SIZE",
        "FTP_UPLOAD_WRITE_BUFFER_SIZE",
        "LOG_CLEANUP_WEEKDAY",
        "LOG_CLEANUP_HOUR"
    ])("should require %s", async (key) => {
        setEnvironment(validEnvironment);
        vi.stubEnv(key, undefined);
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it.each(["FTP_THUMBNAIL_POOL_MIN", "FTP_THUMBNAIL_POOL_MAX"])("rejects a blank %s", async (key) => {
        setEnvironment({ ...validEnvironment, [key]: "" });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("requires a monitor socket path", async () => {
        setEnvironment(validEnvironment);
        vi.stubEnv("SFTP_MONITOR_SOCKET", "");
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it.each([
        ["LOG_CLEANUP_WEEKDAY", "7"],
        ["LOG_CLEANUP_WEEKDAY", ""],
        ["LOG_CLEANUP_HOUR", "24"],
        ["LOG_CLEANUP_HOUR", ""],
        ["SFTP_MONITOR_MAX_EVENTS", "0"],
        ["FTP_DOWNLOAD_READ_BUFFER_SIZE", "0"],
        ["FTP_DOWNLOAD_READ_BUFFER_SIZE", "-1"],
        ["FTP_DOWNLOAD_READ_BUFFER_SIZE", "1.5"],
        ["FTP_UPLOAD_WRITE_BUFFER_SIZE", "0"],
        ["FTP_UPLOAD_WRITE_BUFFER_SIZE", "-1"],
        ["FTP_UPLOAD_WRITE_BUFFER_SIZE", "1.5"]
    ])("rejects invalid %s: %s", async (key, value) => {
        setEnvironment({ ...validEnvironment, [key]: value });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it.each(["LOG_DIRECTORY", "LOG_SERVICES_DIRECTORY"])("should reject a blank %s", async (key) => {
        setEnvironment({ ...validEnvironment, [key]: "   " });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });

    it("should reject a per-owner cache limit above the global limit", async () => {
        setEnvironment({ ...validEnvironment, MEMORY_CACHE_MAX_SIZE_PER_OWNER: "2147483649" });
        await expect(import("../../src/config/environment.js")).rejects.toMatchObject({
            code: "CONFIGURATION_INVALID"
        });
    });
});

function setEnvironment(environment) {
    for (const [key, value] of Object.entries(environment)) {
        vi.stubEnv(key, value);
    }
}
