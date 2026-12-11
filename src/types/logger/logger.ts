import type { LOG_LEVELS } from "../../config/log-services.js";

export type LogLevel = (typeof LOG_LEVELS)[keyof typeof LOG_LEVELS];

export type LogEvent = {
    event: string;
    message: string;
    context?: string;
    error?: unknown;
    redact?: string[];
    completeResult?: boolean;
};

export type LoggerOptions = { level: LogLevel; directory: string; retentionWeeks: number };
