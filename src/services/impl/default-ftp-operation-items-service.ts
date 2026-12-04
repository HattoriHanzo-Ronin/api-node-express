import type FtpOperationItemsService from "../ftp-operation-items-service.js";
import type { FtpOperationItemsServiceDependencies } from "../../types/ftp-operations/default-ftp-operation-items-service.js";
import type {
    FtpOperationItemsByOperation,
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

    /**
     * Returns the items of an operation
     *
     * @param params.operation_id Operation identifier
     * @returns Operation items
     */
    async getByOperation({ operation_id }: FtpOperationItemsByOperation) {
        return this.ftpOperationItemsModel.getByOperation({ operation_id });
    }

    /**
     * Inserts operation items
     *
     * @param params.clientTx Transaction
     * @param params.items Item data
     * @returns Inserted items
     */
    async insertMany({ clientTx, items }: FtpOperationItemInsert<Transaction>) {
        return this.ftpOperationItemsModel.insertMany({ clientTx, items });
    }

    /**
     * Transfers operation items within a transaction
     *
     * @param params.clientTx Transaction
     * @param params.sourceId Source operation identifier
     * @param params.destinationId Destination operation identifier
     * @param params.itemIds Item identifiers
     * @returns Number of transferred items
     */
    async transfer({ clientTx, sourceId, destinationId, itemIds }: FtpOperationItemsTransfer<Transaction>) {
        return this.ftpOperationItemsModel.transfer({ clientTx, sourceId, destinationId, itemIds });
    }

    /**
     * Resets operation items within a transaction
     *
     * @param params.clientTx Transaction
     * @param params.operation_id Operation identifier
     */
    async reset({ clientTx, operation_id }: FtpOperationItemsReset<Transaction>) {
        return this.ftpOperationItemsModel.reset({ clientTx, operation_id });
    }

    /**
     * Updates an item status
     *
     * @param params.id Item identifier
     * @param params.status Item status
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item or null
     */
    async updateStatus(params: FtpOperationItemStatusUpdate<Transaction>) {
        return this.ftpOperationItemsModel.updateStatus(params);
    }

    /**
     * Updates an item destination and optionally its status
     *
     * @param params.id Item identifier
     * @param params.destination_path Destination path
     * @param [params.status] Item status to save with the destination
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item identifier or null
     */
    async updateDestination(params: FtpOperationItemDestinationUpdate<Transaction>) {
        return this.ftpOperationItemsModel.updateDestination(params);
    }
}
