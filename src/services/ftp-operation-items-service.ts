import type {
    FtpOperationItem,
    FtpOperationItemsByOperations,
    FtpOperationItemsReset,
    FtpOperationItemsTransfer,
    FtpOperationItemInsert,
    FtpOperationItemStatusUpdate,
    FtpOperationInsertedItem,
    FtpOperationItemId,
    FtpOperationItemDestinationUpdate
} from "../types/ftp-operations/ftp-operation-items-model.js";

/**
 * FTP operation items service contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface FtpOperationItemsService<Transaction> {
    /**
     * Returns the items of the specified operations
     *
     * @param params.operationIds Operation identifiers
     * @returns Operation items
     */
    getByOperations(params: FtpOperationItemsByOperations): Promise<FtpOperationItem[]>;

    /**
     * Inserts operation items
     *
     * @param params.clientTx Transaction
     * @param params.items Item data
     * @returns Inserted items
     */
    insertMany(params: FtpOperationItemInsert<Transaction>): Promise<FtpOperationInsertedItem[]>;

    /**
     * Resets operation items within a transaction
     *
     * @param params.clientTx Transaction
     * @param params.operation_id Operation identifier
     */
    reset(params: FtpOperationItemsReset<Transaction>): Promise<void>;

    /**
     * Transfers operation items within a transaction
     *
     * @param params.clientTx Transaction
     * @param params.sourceId Source operation identifier
     * @param params.destinationId Destination operation identifier
     * @param params.itemIds Item identifiers
     * @returns Number of transferred items
     */
    transfer(params: FtpOperationItemsTransfer<Transaction>): Promise<number>;

    /**
     * Updates an item status
     *
     * @param params.id Item identifier
     * @param params.status Item status
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item or null
     */
    updateStatus(params: FtpOperationItemStatusUpdate<Transaction>): Promise<FtpOperationItemId | null>;

    /**
     * Updates an item destination and optionally its status
     *
     * @param params.id Item identifier
     * @param params.destination_path Destination path
     * @param [params.status] Item status to save with the destination
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item identifier or null
     */
    updateDestination(params: FtpOperationItemDestinationUpdate<Transaction>): Promise<FtpOperationItemId | null>;
}
