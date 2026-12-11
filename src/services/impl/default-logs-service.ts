import { createHash } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { lstat, open, readdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { LOG_LEVELS, LOG_PAGE_SIZE, LOG_SERVICES } from "../../config/log-services.js";
import API_ERROR from "../../config/errors.js";
import utcLogDateSchema from "../../schemas/common/utc-log-date-schema.js";
import ApiError from "../../utils/error/api-error.js";
import type LogsService from "../logs-service.js";
import type {
    IndexedLogLine,
    IndexedLogRecordParams,
    LogFileSnapshot,
    LogLineIndexParams,
    LogsServiceDependencies
} from "../../types/log-records/default-logs-service.js";
import type {
    LogFileParams,
    LogPageParams,
    LogRecord,
    LogService,
    LogServiceParams,
    LogValue
} from "../../types/log-records/logs-service.js";

/**
 * Default filesystem log reader
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultLogsService implements LogsService {
    private static readonly LEVELS: readonly string[] = Object.values(LOG_LEVELS);
    private readonly dependencies: LogsServiceDependencies;

    constructor({ logDirectory, logServicesDirectory }: LogsServiceDependencies) {
        this.dependencies = { logDirectory: resolve(logDirectory), logServicesDirectory: resolve(logServicesDirectory) };
    }

    async listLogDates({ service }: LogServiceParams) {
        const dates = await this.findLogDates({ service });
        const hash = createHash("sha256");
        const availableDates: string[] = [];
        for (const date of dates) {
            try {
                const file = await lstat(this.getLogPath({ service, date }));
                if (file.isFile()) {
                    const { dev, ino, size, mtimeMs, ctimeMs } = file;
                    availableDates.push(date);
                    hash.update(`${date}:${dev}:${ino}:${size}:${mtimeMs}:${ctimeMs}\n`);
                }
            } catch (error) {
                if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
                    throw error;
                }
            }
        }

        return { dates: availableDates, version: hash.digest("hex") };
    }

    async getVersion(params: LogServiceParams) {
        const { version } = await this.listLogDates(params);
        return version;
    }

    async readLogPage({ service, date, page = 1, level, knownVersion }: LogPageParams) {
        const logPath = this.getLogPath({ service, date });
        const directory = await lstat(dirname(logPath));
        ApiError.handle([
            {
                condition: !directory.isDirectory(),
                message: "No se encontraron registros",
                status: 404,
                apiError: API_ERROR.logsNotFound
            }
        ]);
        const file = await open(logPath, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
            const { ino, size, mtimeMs } = await file.stat();
            const version = `${service}:${date}:${page}:${level ?? "all"}:${ino}:${size}:${mtimeMs}`;
            if (knownVersion === version) {
                return null;
            }

            const logFile = { service, date };
            const matchingLines = await DefaultLogsService.indexMatchingLines({ file, size, logFile, level });
            const totalPages = Math.ceil(matchingLines.length / LOG_PAGE_SIZE);
            matchingLines.sort((first, second) => {
                return second.timestamp.localeCompare(first.timestamp) || second.lineNumber - first.lineNumber;
            });
            const offset = (page - 1) * LOG_PAGE_SIZE;
            const pageLines = matchingLines.slice(offset, offset + LOG_PAGE_SIZE);
            const records: LogRecord[] = [];
            for (const line of pageLines) {
                records.push(await DefaultLogsService.readIndexedRecord({ file, line, logFile }));
            }

            return { records, totalPages, nextPage: page < totalPages ? page + 1 : null, version };
        } finally {
            await file.close();
        }
    }

    private async findLogDates({ service }: LogServiceParams): Promise<string[]> {
        const directory = this.getServiceDirectory({ service });
        let months: Dirent[];
        try {
            months = await readdir(directory, { withFileTypes: true });
        } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") {
                await stat(dirname(directory));
                return [];
            }

            throw error;
        }

        const dates: string[] = [];
        for (const month of months) {
            const { name: monthName } = month;
            if (!month.isDirectory() || !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthName)) {
                continue;
            }

            let files: Dirent[];
            try {
                files = await readdir(join(directory, monthName), { withFileTypes: true });
            } catch (error) {
                if (error instanceof Error && "code" in error && error.code === "ENOENT") {
                    continue;
                }

                throw error;
            }

            for (const file of files) {
                if (!file.isFile() || !file.name.endsWith(".log")) {
                    continue;
                }

                const date = file.name.slice(0, -4);
                if (date.slice(0, 7) === monthName && utcLogDateSchema.safeParse(date).success) {
                    dates.push(date);
                }
            }
        }

        return dates.sort().reverse();
    }

    private getServiceDirectory({ service }: LogServiceParams): string {
        const { logDirectory, logServicesDirectory } = this.dependencies;
        return service === LOG_SERVICES.mainApi ? logDirectory : join(logServicesDirectory, service);
    }

    private getLogPath({ service, date }: LogFileParams): string {
        return join(this.getServiceDirectory({ service }), date.slice(0, 7), `${date}.log`);
    }

    private static async indexMatchingLines({
        file,
        size,
        logFile,
        level
    }: LogLineIndexParams): Promise<IndexedLogLine[]> {
        const matchingLines: IndexedLogLine[] = [];
        let offset = 0;
        let lineNumber = 0;
        for await (const line of DefaultLogsService.readLogLines({ file, size })) {
            lineNumber += 1;
            const { timestamp, level: recordLevel } = DefaultLogsService.parseLogRecord({
                line: line.toString("utf8"),
                logFile,
                lineNumber
            });
            if (level === undefined || recordLevel === level) {
                matchingLines.push({
                    offset,
                    length: line.length,
                    lineNumber,
                    timestamp: DefaultLogsService.getSortTimestamp(timestamp),
                    level: recordLevel
                });
            }

            offset += line.length + 1;
        }

        return matchingLines;
    }

    private static async readIndexedRecord({ file, line, logFile }: IndexedLogRecordParams): Promise<LogRecord> {
        const { offset, length, lineNumber, timestamp, level } = line;
        const buffer = Buffer.alloc(length);
        let bytesRead = 0;
        while (bytesRead < length) {
            const { bytesRead: chunkSize } = await file.read(buffer, bytesRead, length - bytesRead, offset + bytesRead);
            if (chunkSize === 0) {
                throw new Error("Log file changed while reading the selected page");
            }

            bytesRead += chunkSize;
        }

        const record = DefaultLogsService.parseLogRecord({ line: buffer.toString("utf8"), logFile, lineNumber });
        if (DefaultLogsService.getSortTimestamp(record.timestamp) !== timestamp || record.level !== level) {
            throw new Error("Log file changed while reading the selected page");
        }

        return record;
    }

    private static getSortTimestamp(timestamp: string): string {
        return timestamp.replace(/(?:Z|\+00:00)$/, "");
    }

    private static async *readLogLines({ file, size }: Pick<LogFileSnapshot, "file" | "size">): AsyncGenerator<Buffer> {
        if (size === 0) {
            return;
        }

        const stream: AsyncIterable<Buffer> = file.createReadStream({ start: 0, end: size - 1, autoClose: false });
        let remainder: Buffer | undefined;
        for await (const chunk of stream) {
            const data = remainder ? Buffer.concat([remainder, chunk]) : chunk;
            let start = 0;
            let end = data.indexOf("\n");
            while (end !== -1) {
                yield data.subarray(start, end);
                start = end + 1;
                end = data.indexOf("\n", start);
            }

            remainder = start < data.length ? data.subarray(start) : undefined;
        }

        if (remainder) {
            yield remainder;
        }
    }

    private static parseLogRecord({
        line,
        logFile: { date, service },
        lineNumber
    }: {
        line: string;
        logFile: LogFileParams;
        lineNumber: number;
    }): LogRecord {
        let record: LogValue;
        try {
            record = JSON.parse(line);
        } catch {
            throw new SyntaxError(`Invalid log JSON for ${service} on ${date} at line ${lineNumber}`);
        }

        if (!DefaultLogsService.isLogRecord(record, service)) {
            throw new TypeError(`Invalid log record for ${service} on ${date} at line ${lineNumber}`);
        }

        return record;
    }

    private static isLogRecord(record: LogValue, expectedService: LogService): record is LogRecord {
        if (record === null || typeof record !== "object" || Array.isArray(record)) {
            return false;
        }

        const { timestamp, level, service, source, event, message, context } = record;
        return (
            typeof timestamp === "string" &&
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(timestamp) &&
            utcLogDateSchema.safeParse(timestamp.slice(0, 10)).success &&
            Number.isFinite(Date.parse(timestamp)) &&
            typeof level === "string" &&
            DefaultLogsService.LEVELS.includes(level) &&
            service === expectedService &&
            typeof source === "string" &&
            typeof event === "string" &&
            typeof message === "string" &&
            (context === undefined || typeof context === "string")
        );
    }
}
