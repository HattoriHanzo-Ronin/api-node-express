import { closeSync, mkdirSync, openSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import ENV from "../../config/environment.js";
import LOG_EVENT from "../../config/log-events.js";
import type { LogEvent, LoggerOptions, LogLevel } from "../../types/logger/logger.js";

/**
 * Persistent JSON application logger
 *
 * @author HattoriHanzo-Ronin
 */
export default class Logger {
    private static readonly SECRET_FIELDS =
        /password|admin[_-]?pass|secret|token|cookie|authorization|credential|private.?key|sftp.?key|api.?key/i;
    private static readonly DIAGNOSTIC_FIELDS =
        /path|url|query|parameters|detail|headers|body|data|config|request|response/i;
    private static readonly LEVELS: LogLevel[] = ["debug", "info", "warn", "error"];
    private static CLEANUP_TIMER?: NodeJS.Timeout;
    private static FILE?: { date: string; descriptor: number };
    private readonly options: LoggerOptions;
    private readonly source: string;

    private constructor(options: LoggerOptions, source: string) {
        this.options = options;
        this.source = source;
    }

    /**
     * Returns a logger for the given class
     *
     * @param source Class that owns the logger
     * @returns Class logger
     */
    static getLogger(source: { name: string }): Logger {
        const { logLevel, logDirectory, logRetentionWeeks } = ENV;
        const options = { level: logLevel, directory: logDirectory, retentionWeeks: logRetentionWeeks };
        if (!Logger.CLEANUP_TIMER) {
            Logger.cleanup(options);
            Logger.scheduleCleanup(options);
        }

        return new Logger(options, source.name);
    }

    /**
     * Records a debug event
     *
     * @param data Log event
     */
    debug(data: LogEvent): void {
        this.write("debug", data);
    }

    /**
     * Records an informational event
     *
     * @param data Log event
     */
    info(data: LogEvent): void {
        this.write("info", data);
    }

    /**
     * Records a warning event
     *
     * @param data Log event
     */
    warn(data: LogEvent): void {
        this.write("warn", data);
    }

    /**
     * Records an error event
     *
     * @param data Log event
     */
    error(data: LogEvent): void {
        this.write("error", data);
    }

    private write(
        level: LogLevel,
        { event, message, context, error, redact = [], completeResult = false }: LogEvent
    ): void {
        if (Logger.LEVELS.indexOf(level) < Logger.LEVELS.indexOf(this.options.level)) {
            return;
        }

        try {
            const timestamp = new Date().toISOString();
            const date = timestamp.slice(0, 10);
            const directory = path.join(this.options.directory, date.slice(0, 7));
            const seen = new WeakSet<object>();
            const record = {
                timestamp,
                level,
                service: "main-api",
                source: this.source,
                event,
                message: Logger.sanitize(message, seen, redact, false),
                context: Logger.sanitize(context, seen, redact, false),
                error: Logger.sanitize(error, seen, redact, false, completeResult)
            };
            if (Logger.FILE?.date !== date) {
                Logger.closeFile();
                mkdirSync(directory, { recursive: true });
                Logger.FILE = { date, descriptor: openSync(path.join(directory, `${date}.log`), "a") };
            }

            writeFileSync(Logger.FILE.descriptor, `${JSON.stringify(record)}\n`);
        } catch (failure) {
            Logger.closeFile();
            Logger.writeFallback({
                event: LOG_EVENT.loggerWriteFailed,
                message: "Failed to write log record",
                context: `Source: ${this.source}\nEvent: ${event}`,
                error: { cause: failure, record: { level, event, message, context, error } },
                redact,
                completeResult
            });
        }
    }

    private static writeFallback({
        event,
        message,
        context,
        error,
        redact = [],
        completeResult = false
    }: LogEvent): void {
        try {
            const seen = new WeakSet<object>();
            const record = {
                timestamp: new Date().toISOString(),
                level: "error",
                service: "main-api",
                source: "Logger",
                event,
                message,
                context,
                error: Logger.sanitize(error, seen, redact, false, completeResult)
            };
            process.stderr.write(`${JSON.stringify(record)}\n`);
        } catch {}
    }

    private static closeFile(): void {
        if (Logger.FILE) {
            try {
                closeSync(Logger.FILE.descriptor);
            } catch {}

            Logger.FILE = undefined;
        }
    }

    /**
     * Sanitizes diagnostic values while preserving log and error fields
     *
     * @param value Value to serialize
     * @param seen Objects in the current serialization path
     * @param redact Explicit secrets to hide
     * @param includeDiagnostics Preserves diagnostic object fields
     * @param [includeResultDiagnostics] Preserves router result diagnostics
     * @returns Sanitized value
     */
    private static sanitize(
        value: unknown,
        seen: WeakSet<object>,
        redact: string[],
        includeDiagnostics: boolean,
        includeResultDiagnostics: boolean = false
    ): unknown {
        if (typeof value === "string") {
            let text = value;
            for (const secret of redact) {
                if (secret) {
                    text = text
                        .replaceAll(secret, "[redacted]")
                        .replaceAll(JSON.stringify(secret).slice(1, -1), "[redacted]");
                }
            }

            return text
                .replace(/https?:\/\/[^\s)]+/gi, "[url]")
                .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
                .replace(/\bBearer\s+[^\s,;"']+/gi, "Bearer [redacted]")
                .replace(
                    /(["']?(?:password|admin[_-]?pass|secret|token|authorization|cookie|credential|private.?key|sftp.?key|api.?key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
                    "$1[redacted]"
                )
                .replace(/(?:[A-Za-z]:)?\/(?:[^\s/:]+\/)+[^\s:)]*/g, "[path]");
        }

        if (value === null || typeof value !== "object") {
            return typeof value === "bigint" ? value.toString() : value;
        }

        if (seen.has(value)) {
            return "[circular]";
        }

        seen.add(value);
        if (Array.isArray(value)) {
            const items = value.map((item) => Logger.sanitize(item, seen, redact, includeDiagnostics));
            seen.delete(value);
            return items;
        }

        const entries: [string, unknown][] =
            value instanceof Error
                ? Object.entries(
                      Object.assign(
                          { name: value.name, message: value.message, stack: value.stack, cause: value.cause },
                          "toJSON" in value && typeof value.toJSON === "function" ? value.toJSON() : value
                      )
                  )
                : Object.entries(value);
        const result = Object.fromEntries(
            entries.map(([key, item]) => {
                return [
                    key,
                    Logger.SECRET_FIELDS.test(key) || (!includeDiagnostics && Logger.DIAGNOSTIC_FIELDS.test(key))
                        ? "[redacted]"
                        : Logger.sanitize(
                              item,
                              seen,
                              redact,
                              includeDiagnostics || (includeResultDiagnostics && key === "result")
                          )
                ];
            })
        );
        seen.delete(value);
        return result;
    }

    private static cleanup(options: LoggerOptions): void {
        const { directory: logDirectory, retentionWeeks } = options;
        try {
            const now = new Date();
            const monday = Date.UTC(
                now.getUTCFullYear(),
                now.getUTCMonth(),
                now.getUTCDate() - ((now.getUTCDay() + 6) % 7)
            );
            const cutoff = monday - retentionWeeks * 7 * 24 * 60 * 60 * 1000;
            for (const month of readdirSync(logDirectory, { withFileTypes: true })) {
                if (!month.isDirectory() || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month.name)) {
                    continue;
                }

                const directory = path.join(logDirectory, month.name);
                for (const file of readdirSync(directory, { withFileTypes: true })) {
                    if (
                        !file.isFile() ||
                        !/^\d{4}-\d{2}-\d{2}\.log$/.test(file.name) ||
                        !file.name.startsWith(`${month.name}-`)
                    ) {
                        continue;
                    }

                    const date = file.name.slice(0, 10);
                    const time = Date.parse(`${date}T00:00:00.000Z`);
                    if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date && time < cutoff) {
                        unlinkSync(path.join(directory, file.name));
                    }
                }

                if (!readdirSync(directory).length) {
                    rmdirSync(directory);
                }
            }
        } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") {
                return;
            }

            new Logger(options, "Logger").warn({
                event: LOG_EVENT.loggerCleanupFailed,
                message: "Failed to clean expired log files",
                error
            });
        }
    }

    private static scheduleCleanup(options: LoggerOptions): void {
        const { logCleanupWeekday, logCleanupHour } = ENV;
        const now = new Date();
        const nextCleanup = new Date(
            Date.UTC(
                now.getUTCFullYear(),
                now.getUTCMonth(),
                now.getUTCDate() + ((logCleanupWeekday - now.getUTCDay() + 7) % 7),
                logCleanupHour
            )
        );
        if (nextCleanup.getTime() <= now.getTime()) {
            nextCleanup.setUTCDate(nextCleanup.getUTCDate() + 7);
        }

        Logger.CLEANUP_TIMER = setTimeout(() => {
            Logger.cleanup(options);
            Logger.scheduleCleanup(options);
        }, nextCleanup.getTime() - now.getTime());
        Logger.CLEANUP_TIMER.unref();
    }
}
