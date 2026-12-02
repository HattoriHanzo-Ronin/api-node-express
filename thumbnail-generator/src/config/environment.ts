import "dotenv/config";
import { API_ERROR } from "./errors.js";
import ApiError from "../utils/error/api-error.js";
import type { Environment } from "../types/config/environment.js";
import type { LogLevel } from "../types/logger/logger.js";

const {
    PORT,
    API_URL,
    THUMBNAIL_INITIAL_CONCURRENCY,
    THUMBNAIL_CPU_TARGET,
    THUMBNAIL_MEMORY_TARGET,
    THUMBNAIL_SCHEDULER_INTERVAL,
    THUMBNAIL_MAX_OUTPUT_SIZE,
    THUMBNAIL_MAX_PIXELS,
    THUMBNAIL_TIMEOUT,
    LOG_LEVEL,
    LOG_DIRECTORY,
    LOG_RETENTION_WEEKS,
    LOG_MAX_DEPTH,
    LOG_MAX_STRING_LENGTH,
    LOG_MAX_COLLECTION_ENTRIES,
    LOG_CLEANUP_WEEKDAY,
    LOG_CLEANUP_HOUR
} = process.env;
const ENV: Environment = Object.freeze(
    validateConfiguration({
        port: Number(PORT),
        apiUrl: API_URL,
        thumbnailInitialConcurrency: Number(THUMBNAIL_INITIAL_CONCURRENCY),
        thumbnailCpuTarget: Number(THUMBNAIL_CPU_TARGET),
        thumbnailMemoryTarget: Number(THUMBNAIL_MEMORY_TARGET),
        thumbnailSchedulerInterval: Number(THUMBNAIL_SCHEDULER_INTERVAL),
        thumbnailMaxOutputSize: Number(THUMBNAIL_MAX_OUTPUT_SIZE),
        thumbnailMaxPixels: Number(THUMBNAIL_MAX_PIXELS),
        thumbnailTimeout: Number(THUMBNAIL_TIMEOUT),
        logLevel: toLogLevel(LOG_LEVEL),
        logDirectory: LOG_DIRECTORY,
        logRetentionWeeks: Number(LOG_RETENTION_WEEKS),
        logMaxDepth: Number(LOG_MAX_DEPTH),
        logMaxStringLength: Number(LOG_MAX_STRING_LENGTH),
        logMaxCollectionEntries: Number(LOG_MAX_COLLECTION_ENTRIES),
        logCleanupWeekday: Number(LOG_CLEANUP_WEEKDAY?.trim() || undefined),
        logCleanupHour: Number(LOG_CLEANUP_HOUR?.trim() || undefined)
    })
);

function validateConfiguration(environment: Partial<Environment>): Environment {
    const {
        port,
        apiUrl,
        thumbnailInitialConcurrency,
        thumbnailCpuTarget,
        thumbnailMemoryTarget,
        thumbnailSchedulerInterval,
        thumbnailMaxOutputSize,
        thumbnailMaxPixels,
        thumbnailTimeout,
        logLevel,
        logDirectory,
        logRetentionWeeks,
        logMaxDepth,
        logMaxStringLength,
        logMaxCollectionEntries,
        logCleanupWeekday,
        logCleanupHour
    } = environment;
    const VALID_LOG_CLEANUP = [
        { value: logCleanupWeekday, max: 6 },
        { value: logCleanupHour, max: 23 }
    ].every(({ value, max }) => {
        return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
    });
    const VALID_NUMBERS = [
        port,
        thumbnailInitialConcurrency,
        thumbnailCpuTarget,
        thumbnailMemoryTarget,
        thumbnailSchedulerInterval,
        thumbnailMaxOutputSize,
        thumbnailMaxPixels,
        thumbnailTimeout,
        logRetentionWeeks,
        logMaxDepth,
        logMaxStringLength,
        logMaxCollectionEntries
    ].every((value) => typeof value === "number" && Number.isInteger(value) && value > 0);
    const VALID_TARGETS =
        typeof thumbnailCpuTarget === "number" &&
        typeof thumbnailMemoryTarget === "number" &&
        thumbnailCpuTarget <= 100 &&
        thumbnailMemoryTarget <= 100;
    const VALID_URLS = typeof apiUrl === "string" && URL.canParse(apiUrl) && new URL(apiUrl).protocol === "http:";
    const VALID_PORT = typeof port === "number" && port <= 65535;
    const VALID_LOGGER = Boolean(logDirectory?.trim()) && logLevel !== undefined;
    ApiError.handle([
        {
            condition:
                !VALID_LOG_CLEANUP || !VALID_NUMBERS || !VALID_PORT || !VALID_TARGETS || !VALID_URLS || !VALID_LOGGER,
            message: "La configuración del generador de miniaturas no es válida",
            apiError: API_ERROR.configurationInvalid
        }
    ]);
    return environment as Environment;
}

function toLogLevel(level: string | undefined): LogLevel | undefined {
    if (level === "debug" || level === "info" || level === "warn" || level === "error") {
        return level;
    }

    return undefined;
}

export default ENV;
