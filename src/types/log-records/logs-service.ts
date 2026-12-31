import type { LOG_SERVICES } from "../../config/log-services.js";
import type { LogLevel } from "../logger/logger.js";

export type LogService = (typeof LOG_SERVICES)[keyof typeof LOG_SERVICES];
export type LogValue = string | number | boolean | null | LogValue[] | { [key: string]: LogValue };

export type LogRecord = {
    readonly timestamp: string;
    readonly level: LogLevel;
    readonly service: LogService;
    readonly source: string;
    readonly event: string;
    readonly message: string;
    readonly context?: string;
    readonly error?: LogValue;
};

export type LogDateEvents = { readonly date: string; readonly events: readonly string[] };

export type LogDateListing = { readonly dates: LogDateEvents[]; readonly version: string };

export type LogServiceParams = { service: LogService };
export type LogFileParams = LogServiceParams & { date: string };
export type LogPageParams = LogFileParams & { page?: number; level?: LogLevel; event?: string; knownVersion?: string };

export type LogPage = {
    readonly records: readonly LogRecord[];
    readonly nextPage: number | null;
    readonly totalPages: number;
};

export type VersionedLogPage = LogPage & { readonly version: string };
