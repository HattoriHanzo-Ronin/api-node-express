import type FtpOperationsService from "../ftp-operations-service.js";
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
    private readonly ftpOperationsModel: FtpOperationsServiceDependencies<Transaction>["ftpOperationsModel"];

    constructor({ ftpOperationsModel }: FtpOperationsServiceDependencies<Transaction>) {
        this.ftpOperationsModel = ftpOperationsModel;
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
