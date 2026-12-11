import type FtpOperationItemsService from "../ftp-operation-items-service.js";
import type { FtpOperationItemsServiceDependencies } from "../../types/ftp-operations/default-ftp-operation-items-service.js";
import type {
    FtpOperationItemsByOperations,
    FtpOperationItemsReset,
    FtpOperationItemsTransfer,
    FtpOperationItemInsert,
    FtpOperationItemStatusUpdate,
    FtpOperationItemDestinationUpdate
} from "../../types/ftp-operations/ftp-operation-items-model.js";

/**
 * Default FTP operation items service
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultFtpOperationItemsService<Transaction> implements FtpOperationItemsService<Transaction> {
    private readonly ftpOperationItemsModel: FtpOperationItemsServiceDependencies<Transaction>["ftpOperationItemsModel"];

    constructor({ ftpOperationItemsModel }: FtpOperationItemsServiceDependencies<Transaction>) {
        this.ftpOperationItemsModel = ftpOperationItemsModel;
    }

    async getByOperations(params: FtpOperationItemsByOperations) {
        return this.ftpOperationItemsModel.getByOperations(params);
    }

    async insertMany({ clientTx, items }: FtpOperationItemInsert<Transaction>) {
        return this.ftpOperationItemsModel.insertMany({ clientTx, items });
    }

    async transfer({ clientTx, sourceId, destinationId, itemIds }: FtpOperationItemsTransfer<Transaction>) {
        return this.ftpOperationItemsModel.transfer({ clientTx, sourceId, destinationId, itemIds });
    }

    async reset({ clientTx, operation_id }: FtpOperationItemsReset<Transaction>) {
        return this.ftpOperationItemsModel.reset({ clientTx, operation_id });
    }

    async updateStatus(params: FtpOperationItemStatusUpdate<Transaction>) {
        return this.ftpOperationItemsModel.updateStatus(params);
    }

    async updateDestination(params: FtpOperationItemDestinationUpdate<Transaction>) {
        return this.ftpOperationItemsModel.updateDestination(params);
    }
}
