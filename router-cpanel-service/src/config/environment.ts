import "dotenv/config";
import { API_ERROR } from "./errors.js";
import ApiError from "../utils/error/api-error.js";
import type { Environment } from "../types/config/environment.js";
import type { JwtExpiresIn } from "../types/utils/jwt-provider.js";
import type { LogLevel } from "../types/logger/logger.js";

const {
    PORT,
    PUBLIC_URL,
    CHROME_PATH,
    DISPLAY_BASE,
    VNC_PORT_BASE,
    MAX_ACTIVE_USERS,
    MAX_SESSIONS_PER_USER,
    MAX_VNC_CONNECTIONS_PER_SESSION,
    SESSION_INACTIVITY_TIMEOUT,
    RESOURCE_REPORT_HOUR,
    JWT_ACCESS_TOKEN_EXPIRES_IN,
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
        publicUrl: PUBLIC_URL,
        chromePath: CHROME_PATH,
        displayBase: Number(DISPLAY_BASE),
        vncPortBase: Number(VNC_PORT_BASE),
        maxActiveUsers: Number(MAX_ACTIVE_USERS),
        maxSessionsPerUser: Number(MAX_SESSIONS_PER_USER),
        maxVncConnectionsPerSession: Number(MAX_VNC_CONNECTIONS_PER_SESSION),
        sessionInactivityTimeout: Number(SESSION_INACTIVITY_TIMEOUT),
        resourceReportHour:
            RESOURCE_REPORT_HOUR === undefined || RESOURCE_REPORT_HOUR.trim() === ""
                ? NaN
                : Number(RESOURCE_REPORT_HOUR),
        jwtAccessTokenExpiresIn: toJwtExpiresIn(JWT_ACCESS_TOKEN_EXPIRES_IN),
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
        publicUrl,
        chromePath,
        displayBase,
        vncPortBase,
        maxActiveUsers,
        maxSessionsPerUser,
        maxVncConnectionsPerSession,
        sessionInactivityTimeout,
        resourceReportHour,
        jwtAccessTokenExpiresIn,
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
        displayBase,
        vncPortBase,
        maxActiveUsers,
        maxSessionsPerUser,
        maxVncConnectionsPerSession,
        sessionInactivityTimeout,
        logRetentionWeeks,
        logMaxDepth,
        logMaxStringLength,
        logMaxCollectionEntries
    ].every((value) => typeof value === "number" && Number.isInteger(value) && value > 0);
    const VALID_STRINGS = [chromePath, jwtAccessTokenExpiresIn].every(
        (value) => typeof value === "string" && value.length > 0
    );
    const VALID_PUBLIC_URL =
        typeof publicUrl === "string" &&
        URL.canParse(publicUrl) &&
        ["http:", "https:"].includes(new URL(publicUrl).protocol);
    const VALID_PORTS = [port, vncPortBase].every((value) => typeof value === "number" && value <= 65535);

    ApiError.handle([
        {
            condition:
                !VALID_LOG_CLEANUP ||
                !VALID_NUMBERS ||
                !VALID_STRINGS ||
                !VALID_PUBLIC_URL ||
                !VALID_PORTS ||
                !logLevel ||
                !logDirectory?.trim() ||
                typeof resourceReportHour !== "number" ||
                !Number.isInteger(resourceReportHour) ||
                resourceReportHour < 0 ||
                resourceReportHour > 23,
            message: "La configuración del servicio de paneles de router no es válida",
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

function toJwtExpiresIn(value: string | undefined): JwtExpiresIn | undefined {
    if (!value || !isJwtExpiresIn(value)) {
        return undefined;
    }

    return value;
}

function isJwtExpiresIn(value: string): value is JwtExpiresIn {
    return /^\d+(?:\.\d+)?\s*(?:ms|s|m|h|d|w|y|sec(?:ond)?s?|min(?:ute)?s?|hr(?:s)?|hour(?:s)?|day(?:s)?|week(?:s)?|year(?:s)?)$/i.test(
        value
    );
}

export default ENV;
