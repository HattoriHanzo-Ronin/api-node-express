import {
    closeSync,
    openSync,
    mkdtempSync,
    mkdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
    existsSync,
    unlinkSync
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("node:fs", async (importOriginal) => {
    const original = await importOriginal<typeof import("node:fs")>();
    return {
        ...original,
        openSync: vi.fn(original.openSync),
        closeSync: vi.fn(original.closeSync),
        unlinkSync: vi.fn(original.unlinkSync)
    };
});
const environment = vi.hoisted(() => {
    return {
        logLevel: "info",
        logDirectory: "",
        logRetentionWeeks: 8,
        logCleanupWeekday: 1,
        logCleanupHour: 0
    };
});
vi.mock("../../../src/config/environment.js", () => ({ default: environment }));
import ApiError from "../../../src/utils/error/api-error.js";

describe("Logger", () => {
    let directory: string;
    let Logger: typeof import("../../../src/utils/logger/logger.js").default;

    beforeEach(async () => {
        vi.resetModules();
        directory = mkdtempSync(path.join(tmpdir(), "thumbnail-log-"));
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-04T23:59:59.000Z"));
        environment.logLevel = "info";
        environment.logDirectory = directory;
        environment.logRetentionWeeks = 8;
        environment.logCleanupWeekday = 1;
        environment.logCleanupHour = 0;
        ({ default: Logger } = await import("../../../src/utils/logger/logger.js"));
    });

    afterEach(() => {
        for (const result of vi.mocked(openSync).mock.results) {
            if (result.type === "return") {
                try {
                    closeSync(result.value);
                } catch {}
            }
        }

        vi.mocked(openSync).mockClear();
        vi.useRealTimers();
        rmSync(directory, { recursive: true, force: true });
    });

    it("writes filtered JSON records to UTC daily files and appends after restart", async () => {
        const logger = Logger.getLogger({ name: "first" });
        logger.debug({ event: "ignored", message: "ignored" });
        logger.info({
            event: "first",
            message: "first",
            context:
                "User: user-id, office\nuploadId: upload-id\ndownloadId: download-id\noperationId: operation-id\nLimit: 4"
        });
        Logger.getLogger({ name: "another" });
        expect(vi.getTimerCount()).toBe(1);
        vi.resetModules();
        const { default: RestartedLogger } = await import("../../../src/utils/logger/logger.js");
        RestartedLogger.getLogger({ name: "second" }).warn({ event: "second", message: "second" });
        vi.setSystemTime(new Date("2026-01-05T00:00:00.000Z"));
        logger.info({ event: "third", message: "third" });
        const records = readFileSync(path.join(directory, "2026-01", "2026-01-04.log"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
        expect(records.map(({ event }) => event)).toEqual(["first", "second"]);
        expect(records[0]).toMatchObject({
            timestamp: "2026-01-04T23:59:59.000Z",
            level: "info",
            service: "main-api",
            source: "first",
            context:
                "User: user-id, office\nuploadId: upload-id\ndownloadId: download-id\noperationId: operation-id\nLimit: 4"
        });
        expect(JSON.parse(readFileSync(path.join(directory, "2026-01", "2026-01-05.log"), "utf8")).event).toBe("third");
    });

    it("shares the daily file between loggers and closes it on rotation", () => {
        vi.mocked(openSync).mockClear();
        vi.mocked(closeSync).mockClear();
        const first = Logger.getLogger({ name: "first" });
        const second = Logger.getLogger({ name: "second" });
        first.info({ event: "first", message: "first" });
        second.info({ event: "second", message: "second" });
        expect(openSync).toHaveBeenCalledTimes(1);
        expect(closeSync).not.toHaveBeenCalled();
        vi.setSystemTime(new Date("2026-01-05T00:00:00.000Z"));
        second.info({ event: "third", message: "third" });
        expect(openSync).toHaveBeenCalledTimes(2);
        expect(closeSync).toHaveBeenCalledTimes(1);
    });

    it("cleans expired dates across years without touching unrelated files", () => {
        for (const month of ["2025-10", "2025-11", "2026-01"]) {
            mkdirSync(path.join(directory, month));
        }

        writeFileSync(path.join(directory, "2025-10", "2025-10-31.log"), "old");
        writeFileSync(path.join(directory, "2025-11", "2025-11-03.log"), "keep");
        writeFileSync(path.join(directory, "2025-11", "unrelated.txt"), "keep");
        writeFileSync(path.join(directory, "2026-01", "2026-01-04.log"), "current");
        Logger.getLogger({ name: "test" });
        expect(existsSync(path.join(directory, "2025-10"))).toBe(false);
        expect(existsSync(path.join(directory, "2025-11", "2025-11-03.log"))).toBe(true);
        expect(existsSync(path.join(directory, "2025-11", "unrelated.txt"))).toBe(true);
        expect(existsSync(path.join(directory, "2026-01", "2026-01-04.log"))).toBe(true);
        vi.advanceTimersByTime(1000);
        expect(existsSync(path.join(directory, "2025-11", "2025-11-03.log"))).toBe(false);
    });

    it("preserves long text, complete collections and deeply nested causes", () => {
        const message = "x".repeat(10000);
        const context = `User: user-id\nDiagnostic: ${message}`;
        const entries = Array.from({ length: 75 }, (_, index) => index);
        const fields = Object.fromEntries(entries.map((index) => [`field_${index}`, index]));
        const nested: Record<string, unknown> = {};
        let current = nested;
        for (let index = 0; index < 20; index += 1) {
            const next: Record<string, unknown> = {};
            current.next = next;
            current = next;
        }

        current.value = "complete";
        let failure = new Error("Original failure");
        for (let index = 0; index < 20; index += 1) {
            failure = new Error(`Failure ${index}`, { cause: failure });
        }

        Logger.getLogger({ name: "diagnostics" }).error({
            event: "operation.failed",
            message,
            context,
            error: { entries, fields, nested, failure }
        });
        const record = JSON.parse(readFileSync(path.join(directory, "2026-01", "2026-01-04.log"), "utf8"));
        expect(record.message).toBe(message);
        expect(record.context).toBe(context);
        expect(record.error.entries).toEqual(entries);
        expect(record.error.fields).toEqual(fields);
        let serializedNested = record.error.nested;
        let serializedFailure = record.error.failure;
        for (let index = 0; index < 20; index += 1) {
            serializedNested = serializedNested.next;
            serializedFailure = serializedFailure.cause;
        }

        expect(serializedNested.value).toBe("complete");
        expect(serializedFailure.message).toBe("Original failure");
        expect(serializedFailure.stack).toContain("Original failure");
    });

    it.each([
        [1, 1],
        [2, 25]
    ])("schedules cleanup at UTC weekday %i after %i hours", async (weekday, hours) => {
        vi.setSystemTime(new Date("2026-01-05T08:00:00.000Z"));
        environment.logCleanupWeekday = weekday;
        environment.logCleanupHour = 9;
        vi.resetModules();
        ({ default: Logger } = await import("../../../src/utils/logger/logger.js"));
        Logger.getLogger({ name: "cleanup" });
        const oldDirectory = path.join(directory, "2025-11");
        mkdirSync(oldDirectory);
        const expired = path.join(oldDirectory, "2025-11-03.log");
        writeFileSync(expired, "expired");
        vi.advanceTimersByTime(hours * 3600000 - 1);
        expect(existsSync(expired)).toBe(true);
        vi.advanceTimersByTime(1);
        expect(existsSync(expired)).toBe(false);
    });

    it("serializes causes and redacts sensitive context and circular values", () => {
        const logger = Logger.getLogger({ name: "test" });
        const cause = new Error('connection failed {"password":"private-value"}');
        const context: Record<string, unknown> = { password: "secret", authorization: "bearer-value", original: cause };
        context.self = context;
        const error = new ApiError({ message: "failed", cause, context });
        for (let index = 0; index < 60; index += 1) {
            Object.defineProperty(error, `extra${index}`, { value: index, enumerable: true });
        }
        logger.error({ event: "failure", message: "failed", error });
        const record = JSON.parse(readFileSync(path.join(directory, "2026-01", "2026-01-04.log"), "utf8"));
        expect(record.error.cause.message).toBe('connection failed {"password":[redacted]}');
        expect(record.error.cause.stack).toBeDefined();
        expect(record.error.context).toMatchObject({
            password: "[redacted]",
            authorization: "[redacted]",
            self: "[circular]"
        });
        expect(() => ApiError.handle([{ condition: true, message: "wrapped", cause: error }])).toThrowError(
            expect.objectContaining({ cause: error })
        );
    });

    it("writes the original filesystem diagnostic fields for a log read failure", () => {
        try {
            readFileSync(path.join(directory, "missing.log"));
        } catch (error) {
            Logger.getLogger({ name: "DefaultLogsFacade" }).error({
                event: "logs.read.failed",
                message: "Failed to read local logs",
                context: "Service: thumbnail-generator",
                error
            });
        }

        const record = JSON.parse(readFileSync(path.join(directory, "2026-01", "2026-01-04.log"), "utf8"));
        expect(record).toMatchObject({
            source: "DefaultLogsFacade",
            event: "logs.read.failed",
            context: "Service: thumbnail-generator",
            error: { code: "ENOENT", syscall: "open", path: "[redacted]" }
        });
        expect(record.error.errno).toEqual(expect.any(Number));
        expect(record.error.message).toContain("ENOENT");
        expect(record.error.stack).toContain("ENOENT");
    });

    it("reports write failures to stderr without interrupting work or exposing secrets", () => {
        const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        try {
            const file = path.join(directory, "file");
            writeFileSync(file, "not a directory");
            environment.logDirectory = file;
            const logger = Logger.getLogger({ name: "test" });
            stderr.mockClear();
            expect(() => {
                logger.error({ event: "test", message: "test", error: { password: "private-value", code: 4 } });
            }).not.toThrow();
            expect(stderr).toHaveBeenCalledOnce();
            const record = JSON.parse(String(stderr.mock.calls[0][0]));
            expect(record).toMatchObject({
                level: "error",
                source: "Logger",
                event: "logger.write.failed",
                context: "Source: test\nEvent: test",
                error: {
                    cause: { code: "ENOTDIR" },
                    record: { event: "test", error: { password: "[redacted]", code: 4 } }
                }
            });
            expect(String(stderr.mock.calls[0][0])).not.toContain("private-value");
        } finally {
            stderr.mockRestore();
        }
    });

    it("records a failed retention cleanup once and preserves the original error", () => {
        const oldDirectory = path.join(directory, "2025-01");
        mkdirSync(oldDirectory);
        const expired = path.join(oldDirectory, "2025-01-01.log");
        writeFileSync(expired, "expired");
        const error = Object.assign(new Error("Permission denied"), { code: "EACCES", syscall: "unlink" });
        vi.mocked(unlinkSync).mockImplementationOnce(() => {
            throw error;
        });
        expect(() => Logger.getLogger({ name: "test" })).not.toThrow();
        const records = readFileSync(path.join(directory, "2026-01", "2026-01-04.log"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({
            event: "logger.cleanup.failed",
            error: { message: "Permission denied", code: "EACCES", syscall: "unlink" }
        });
        expect(existsSync(expired)).toBe(true);
    });

    it("redacts supplied credentials and PostgreSQL query details", () => {
        const logger = Logger.getLogger({ name: "test" });
        const secret = 'admin"secret';
        const error = Object.assign(new Error(`Router failed: ${secret} AA:BB:CC:DD:EE:FF`), {
            query: "private query",
            detail: "private detail",
            admin_pass: "another-secret"
        });
        logger.error({ event: "failure", message: "Failure", error, redact: [secret] });
        const output = readFileSync(path.join(directory, "2026-01", "2026-01-04.log"), "utf8");
        const record = JSON.parse(output);
        expect(record.error.message).toBe("Router failed: [redacted] AA:BB:CC:DD:EE:FF");
        expect(record.error.stack).toContain("Router failed: [redacted] AA:BB:CC:DD:EE:FF");
        expect(record.error.query).toBe("[redacted]");
        expect(record.error.detail).toBe("[redacted]");
        expect(record.error.admin_pass).toBe("[redacted]");
        expect(output).not.toContain(JSON.stringify(secret).slice(1, -1));
    });

    it("writes complete router results and identifiers while redacting credentials", () => {
        const logger = Logger.getLogger({ name: "router" });
        const entries = Array.from({ length: 60 }, (_, index) => ({ index }));
        const result = { error_code: 42, data: { entries }, password: "private", token: "secret" };
        logger.warn({
            event: "router.automation.error",
            message: "Router automation failed",
            context: "Router: router-1\nDevice MAC: AA:BB:CC:DD:EE:FF\nKey: white_list_1",
            error: { result },
            completeResult: true
        });
        const record = JSON.parse(readFileSync(path.join(directory, "2026-01", "2026-01-04.log"), "utf8"));
        expect(record.context).toContain("AA:BB:CC:DD:EE:FF\nKey: white_list_1");
        expect(record.error.result).toEqual({ ...result, password: "[redacted]", token: "[redacted]" });
    });
});
