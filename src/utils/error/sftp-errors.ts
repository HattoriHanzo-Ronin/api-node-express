import API_ERROR from "../../config/errors.js";
import type { SftpDisconnectionErrorParams } from "../../types/ftp/sftp-errors.js";
import ApiError from "./api-error.js";

const { ftpQuotaExceeded, ftpStorageFull, ftpManagerClosed, ftpPoolRestoreFailed, ftpSessionClosed } = API_ERROR;

/**
 * Centralizes SFTP error handling
 *
 * @author HattoriHanzo-Ronin
 */
export default class SftpErrors {
    private static readonly SERVICE_UNAVAILABLE = 503;

    /**
     * Identifies an SFTP storage failure already translated for the client
     *
     * @param error Reported error
     * @returns Whether storage prevented the requested mutation
     */
    static isStorageFailure(error: unknown): boolean {
        return error instanceof ApiError && (error.code === ftpQuotaExceeded || error.code === ftpStorageFull);
    }

    /**
     * Identifies a closed SFTP connection, session or manager
     *
     * @param error Reported error
     * @returns Whether the SFTP interruption was reported by the connection manager
     */
    static isDisconnection(error: unknown): boolean {
        return (
            error instanceof ApiError &&
            (error.code === ftpPoolRestoreFailed || error.code === ftpSessionClosed || error.code === ftpManagerClosed)
        );
    }

    /**
     * Creates the application error for a disconnected SFTP server
     *
     * @param [params.cause] Original failure
     * @param [params.interruptionCode] Code of an operation that will be resumed
     * @returns Application error for the disconnected server
     */
    static disconnected({ cause, interruptionCode }: SftpDisconnectionErrorParams = {}): ApiError {
        if (
            !interruptionCode &&
            cause instanceof ApiError &&
            cause.code === ftpPoolRestoreFailed &&
            cause.status === SftpErrors.SERVICE_UNAVAILABLE
        ) {
            return cause;
        }

        return new ApiError({
            message: "Servidor desconectado",
            status: interruptionCode ? 500 : SftpErrors.SERVICE_UNAVAILABLE,
            apiError: interruptionCode ?? ftpPoolRestoreFailed,
            details: interruptionCode ? [{ message: "La operación se reanudará al reconectar." }] : undefined,
            cause
        });
    }
}
