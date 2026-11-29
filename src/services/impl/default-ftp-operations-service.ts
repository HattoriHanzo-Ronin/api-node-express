import type FtpOperationsService from "../ftp-operations-service.js";
import type { FtpQueuePersistenceParams } from "../../types/ftp-operations/ftp-operations-service.js";
import { API_ERROR } from "../../config/errors.js";
import { LOG_EVENT } from "../../config/log-events.js";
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

    async getById({ id }: FtpOperationId) {
        return this.ftpOperationsModel.getById({ id });
    }

    async getAll({ statuses, parentId, userId, orderBy }: FtpOperationsFilter) {
        return this.ftpOperationsModel.getAll({ statuses, parentId, userId, orderBy });
    }

    async insert({ clientTx, operation }: FtpOperationInsert<Transaction>) {
        return this.ftpOperationsModel.insert({ clientTx, operation });
    }

    async updateStatusInTransaction({ clientTx, id, status }: FtpOperationStatusUpdateTransaction<Transaction>) {
        return this.ftpOperationsModel.updateStatusInTransaction({ clientTx, id, status });
    }

    async updateStatus({ id, status }: FtpOperationStatusUpdate) {
        return this.ftpOperationsModel.updateStatus({ id, status });
    }
}
