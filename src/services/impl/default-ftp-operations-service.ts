import type FtpOperationsService from "../ftp-operations-service.js";
import type { FtpQueuePersistenceParams } from "../../types/ftp-operations/ftp-operations-service.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import ApiError from "../../utils/error/api-error.js";
import Logger from "../../utils/logger/logger.js";
import type { FtpOperationsServiceDependencies } from "../../types/ftp-operations/default-ftp-operations-service.js";
import type {
    FtpOperationId,
    FtpOperationInsert,
    FtpOperationStatusUpdate,
    FtpOperationStatusUpdateTransaction,
    FtpOperationsFilter
} from "../../types/ftp-operations/ftp-operations-model.js";

/**
 * Default FTP operations service
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultFtpOperationsService<Transaction> implements FtpOperationsService<Transaction> {
    private static readonly LOGGER = Logger.getLogger(DefaultFtpOperationsService);
    private readonly ftpOperationsModel: FtpOperationsServiceDependencies<Transaction>["ftpOperationsModel"];

    constructor({ ftpOperationsModel }: FtpOperationsServiceDependencies<Transaction>) {
        this.ftpOperationsModel = ftpOperationsModel;
    }

    /**
     * Persists an operation in the queue
     *
     * @param params.userId User identifier
     * @param params.type Operation type
     * @param params.persist Persistence callback
     * @returns Persisted operation data
     */
    async persistQueued<Result>({ userId, type, persist }: FtpQueuePersistenceParams<Result>) {
        try {
            return await persist();
        } catch (error) {
            DefaultFtpOperationsService.LOGGER.error({
                event: LOG_EVENT.databaseOperationFailed,
                message: "Failed to persist queued FTP operation",
                context: `User: ${userId}\nOperation: ${type}`,
                error
            });
            throw new ApiError({
                message: "No se pudo registrar la operación en cola",
                apiError: API_ERROR.ftpQueuePersistenceFailed,
                cause: error
            });
        }
    }

    /**
     * Returns an operation by its identifier
     *
     * @param params.id Operation identifier
     * @returns Operation or null
     */
    async getById({ id }: FtpOperationId) {
        return this.ftpOperationsModel.getById({ id });
    }

    /**
     * Returns operations matching the filters
     *
     * @param [params.statuses] Operation statuses
     * @param [params.parentId] Parent operation identifier
     * @param [params.userId] User identifier
     * @param [params.orderBy] Order column
     * @returns Matching operations
     */
    async getAll({ statuses, parentId, userId, orderBy }: FtpOperationsFilter) {
        return this.ftpOperationsModel.getAll({ statuses, parentId, userId, orderBy });
    }

    /**
     * Inserts an operation
     *
     * @param params.clientTx Transaction
     * @param params.operation Operation data
     * @returns Inserted operation identifier
     */
    async insert({ clientTx, operation }: FtpOperationInsert<Transaction>) {
        return this.ftpOperationsModel.insert({ clientTx, operation });
    }

    /**
     * Updates an operation status within a transaction
     *
     * @param params.clientTx Transaction
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation identifier
     */
    async updateStatusInTransaction({ clientTx, id, status }: FtpOperationStatusUpdateTransaction<Transaction>) {
        return this.ftpOperationsModel.updateStatusInTransaction({ clientTx, id, status });
    }

    /**
     * Updates an operation status
     *
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation identifier or null
     */
    async updateStatus({ id, status }: FtpOperationStatusUpdate) {
        return this.ftpOperationsModel.updateStatus({ id, status });
    }
}
