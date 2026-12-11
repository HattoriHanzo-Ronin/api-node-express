import type { FileHandle } from "node:fs/promises";
import type { LogFileParams, LogPageParams } from "./logs-service.js";
import type { LogLevel } from "../logger/logger.js";

export type LogsServiceDependencies = { logDirectory: string; logServicesDirectory: string };

export type IndexedLogLine = {
    offset: number;
    length: number;
    lineNumber: number;
    timestamp: string;
    level: LogLevel;
};

export type LogFileSnapshot = { file: FileHandle; size: number; logFile: LogFileParams };
export type LogLineIndexParams = LogFileSnapshot & Pick<LogPageParams, "level">;
export type IndexedLogRecordParams = Pick<LogFileSnapshot, "file" | "logFile"> & { line: IndexedLogLine };
