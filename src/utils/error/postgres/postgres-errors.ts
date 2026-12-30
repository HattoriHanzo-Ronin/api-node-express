import API_ERROR from "../../../config/errors.js";
import ApiError from "../api-error.js";
import Logger from "../../logger/logger.js";
import LOG_EVENT from "../../../config/log-events.js";
import { DatabaseError } from "pg-protocol";

const {
    whitelistAlreadyAllowed,
    whitelistKeyGenerationFailed,
    deviceNameAlreadyExists,
    deviceIpAlreadyInUse,
    connectionMacAlreadyExists,
    userUsernameAlreadyExists,
    userHasFtpOperations,
    refreshTokenUserNotFound,
    invalidToken,
    deviceOperationInProgress,
    deviceNotFound,
    connectionNotFound,
    whitelistRouterNotFound
} = API_ERROR;

/**
 * Centralizes the translation of PostgreSQL errors into application errors
 *
 * @author HattoriHanzo-Ronin
 */
export default class PostgresErrors {
    private static readonly LOGGER = Logger.getLogger(PostgresErrors);
    private static readonly UNIQUE_VIOLATION = "23505";
    private static readonly FOREIGN_KEY_VIOLATION = "23503";
    private static readonly CHECK_VIOLATION = "23514";

    /**
     * Translates whitelist PostgreSQL errors
     *
     * @param error Caught error to translate
     */
    static whitelist(error: unknown): void {
        if (!(error instanceof DatabaseError)) {
            return;
        }

        const { code, constraint } = error;
        ApiError.handle([
            {
                condition: code === PostgresErrors.UNIQUE_VIOLATION,
                execute: () => {
                    ApiError.handle([
                        {
                            condition: constraint === "whitelist_pk",
                            message: "El dispositivo ya se encuentra autorizado",
                            status: 400,
                            apiError: whitelistAlreadyAllowed,
                            cause: error
                        },
                        {
                            condition: constraint === "whitelist_router_id_key_unique",
                            execute: () => {
                                PostgresErrors.LOGGER.error({
                                    event: LOG_EVENT.databaseOperationFailed,
                                    message: "Failed to generate whitelist key",
                                    error
                                });
                            },
                            message: "Error al generar la clave de autorización",
                            apiError: whitelistKeyGenerationFailed,
                            cause: error
                        }
                    ]);
                }
            },
            {
                condition: code === PostgresErrors.FOREIGN_KEY_VIOLATION,
                execute: () => {
                    ApiError.handle([
                        {
                            condition: constraint === "whitelist_router_id_fk",
                            message: "El router no existe",
                            status: 404,
                            apiError: whitelistRouterNotFound,
                            cause: error
                        },
                        {
                            condition: constraint === "whitelist_connection_mac_fk",
                            message: "La conexión no existe",
                            status: 404,
                            apiError: connectionNotFound,
                            cause: error
                        }
                    ]);
                }
            }
        ]);
    }

    /**
     * Translates device PostgreSQL errors
     *
     * @param error Caught error to translate
     */
    static devices(error: unknown): void {
        if (!(error instanceof DatabaseError)) {
            return;
        }

        PostgresErrors.activeDeviceOperation(error);
        const { code, constraint } = error;
        ApiError.handle([
            {
                condition: code === PostgresErrors.UNIQUE_VIOLATION,
                execute: () => {
                    ApiError.handle([
                        {
                            condition: constraint === "devices_name_unique",
                            message: "El nombre del dispositivo ya está en uso",
                            status: 409,
                            apiError: deviceNameAlreadyExists,
                            cause: error
                        },
                        {
                            condition: constraint === "devices_ip_unique",
                            message: "La ip ya está en uso",
                            status: 409,
                            apiError: deviceIpAlreadyInUse,
                            cause: error
                        }
                    ]);
                }
            }
        ]);
    }

    /**
     * Translates connection PostgreSQL errors
     *
     * @param error Caught error to translate
     */
    static connections(error: unknown): void {
        if (!(error instanceof DatabaseError)) {
            return;
        }

        const { code, constraint } = error;
        ApiError.handle([
            {
                condition: code === PostgresErrors.UNIQUE_VIOLATION && constraint === "connections_mac_unique",
                message: "La mac ya está en uso",
                status: 409,
                apiError: connectionMacAlreadyExists,
                cause: error
            },
            {
                condition: code === PostgresErrors.FOREIGN_KEY_VIOLATION && constraint === "connections_device_id_fk",
                message: "El dispositivo no existe",
                status: 404,
                apiError: deviceNotFound,
                cause: error
            }
        ]);
    }

    /**
     * Translates user PostgreSQL errors
     *
     * @param error Caught error to translate
     */
    static users(error: unknown): void {
        if (!(error instanceof DatabaseError)) {
            return;
        }

        const { code, constraint } = error;
        ApiError.handle([
            {
                condition: code === PostgresErrors.UNIQUE_VIOLATION && constraint === "users_username_unique",
                message: "El nombre de usuario ya está en uso",
                status: 409,
                apiError: userUsernameAlreadyExists,
                cause: error
            },
            {
                condition: code === PostgresErrors.FOREIGN_KEY_VIOLATION && constraint === "ftp_operations_user_id_fk",
                message: "El usuario tiene operaciones FTP registradas",
                status: 409,
                apiError: userHasFtpOperations,
                cause: error
            }
        ]);
    }

    /**
     * Translates refresh token PostgreSQL errors
     *
     * @param error Caught error to translate
     */
    static refreshTokens(error: unknown): void {
        if (!(error instanceof DatabaseError)) {
            return;
        }

        const { code, constraint } = error;
        ApiError.handle([
            {
                condition: code === PostgresErrors.CHECK_VIOLATION && constraint === "refresh_tokens_user_active_check",
                message: "Token no válido",
                status: 401,
                apiError: invalidToken,
                cause: error
            },
            {
                condition: code === PostgresErrors.FOREIGN_KEY_VIOLATION && constraint === "refresh_tokens_user_id_fk",
                message: "El usuario no existe",
                status: 404,
                apiError: refreshTokenUserNotFound,
                cause: error
            }
        ]);
    }

    /**
     * Translates device operation PostgreSQL errors
     *
     * @param error Caught error to translate
     */
    static deviceOperations(error: unknown): void {
        if (!(error instanceof DatabaseError)) {
            return;
        }

        PostgresErrors.activeDeviceOperation(error);
    }

    private static activeDeviceOperation(error: DatabaseError): void {
        const { code, constraint } = error;
        ApiError.handle([
            {
                condition:
                    (code === PostgresErrors.FOREIGN_KEY_VIOLATION && constraint === "devices_active_operations_fk") ||
                    (code === PostgresErrors.UNIQUE_VIOLATION &&
                        constraint === "device_operations_active_device_unique_idx"),
                message: "El dispositivo tiene una operación pendiente",
                status: 409,
                apiError: deviceOperationInProgress,
                cause: error
            }
        ]);
    }
}
