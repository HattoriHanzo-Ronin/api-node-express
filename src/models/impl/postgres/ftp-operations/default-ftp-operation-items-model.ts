import type { ITask } from "pg-promise";
import { FTP_OPERATION_ITEM_STATUS } from "../../../../config/constants.js";
import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";
import { FTP_OPERATION_ITEMS_COLUMNS } from "./columns.js";
import type {
    FtpOperationItem,
    FtpOperationItemsByOperation,
    FtpOperationItemsReset,
    FtpOperationItemsTransfer,
    FtpOperationItemInsert,
    FtpOperationItemStatusUpdate,
    FtpOperationInsertedItem,
    FtpOperationItemId,
    FtpOperationItemDestinationUpdate
} from "../../../../types/ftp-operations/ftp-operation-items-model.js";

/**
 * Default PostgreSQL FTP operation items model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultFtpOperationItemsModel {
    private static readonly CLIENT = PostgresClient.getClient();

    /**
     * Returns the items of an operation
     *
     * @param params.operation_id Operation identifier
     * @returns Operation items
     */
    static async getByOperation({ operation_id }: FtpOperationItemsByOperation): Promise<FtpOperationItem[]> {
        return DefaultFtpOperationItemsModel.CLIENT.any<FtpOperationItem>(
            "select * from ftp_operation_items where operation_id = $1",
            [operation_id]
        );
    }

    /**
     * Inserts operation items
     *
     * @param params.clientTx Transaction
     * @param params.items Item data
     * @returns Inserted items
     */
    static async insertMany({
        clientTx,
        items
    }: FtpOperationItemInsert<ITask<unknown>>): Promise<FtpOperationInsertedItem[]> {
        return clientTx.any<FtpOperationInsertedItem>(
            PostgresClient.helpers().insert(items, FTP_OPERATION_ITEMS_COLUMNS.insert) +
                " returning id, source_path, destination_path"
        );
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
    static async transfer({
        clientTx,
        sourceId,
        destinationId,
        itemIds
    }: FtpOperationItemsTransfer<ITask<unknown>>): Promise<number> {
        const result = await clientTx.result(
            "update ftp_operation_items set operation_id = $2 where operation_id = $1 and id = any($3::uuid[])",
            [sourceId, destinationId, itemIds]
        );
        return result.rowCount;
    }

    /**
     * Resets operation items within a transaction
     *
     * @param params.clientTx Transaction
     * @param params.operation_id Operation identifier
     */
    static async reset({ clientTx, operation_id }: FtpOperationItemsReset<ITask<unknown>>): Promise<void> {
        await clientTx.none("update ftp_operation_items set status = $2 where operation_id = $1", [
            operation_id,
            FTP_OPERATION_ITEM_STATUS.pending
        ]);
    }

    /**
     * Updates an item status
     *
     * @param params.id Item identifier
     * @param params.status Item status
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item or null
     */
    static async updateStatus({
        id,
        status,
        clientTx
    }: FtpOperationItemStatusUpdate<ITask<unknown>>): Promise<FtpOperationItemId | null> {
        return (clientTx ?? DefaultFtpOperationItemsModel.CLIENT).oneOrNone<FtpOperationItemId>(
            "update ftp_operation_items set status = $2 where id = $1 returning id",
            [id, status]
        );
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
    static async updateDestination({
        id,
        destination_path,
        status,
        clientTx
    }: FtpOperationItemDestinationUpdate<ITask<unknown>>): Promise<FtpOperationItemId | null> {
        const client = clientTx ?? DefaultFtpOperationItemsModel.CLIENT;
        return client.oneOrNone<FtpOperationItemId>(
            "update ftp_operation_items set destination_path = $2, status = coalesce($3, status) where id = $1 returning id",
            [id, destination_path, status ?? null]
        );
    }
}
