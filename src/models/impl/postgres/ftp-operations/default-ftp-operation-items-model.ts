import type { ITask } from "pg-promise";
import { FTP_OPERATION_ITEM_STATUS } from "../../../../config/constants.js";
import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";
import { FTP_OPERATION_ITEMS_COLUMNS } from "./columns.js";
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
} from "../../../../types/ftp-operations/ftp-operation-items-model.js";

/**
 * Default PostgreSQL FTP operation items model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultFtpOperationItemsModel {
    private static readonly CLIENT = PostgresClient.getClient();

    static async getByOperations({ operationIds }: FtpOperationItemsByOperations): Promise<FtpOperationItem[]> {
        return DefaultFtpOperationItemsModel.CLIENT.any<FtpOperationItem>(
            "select * from ftp_operation_items where operation_id = any($1::uuid[])",
            [operationIds]
        );
    }

    static async insertMany({
        clientTx,
        items
    }: FtpOperationItemInsert<ITask<unknown>>): Promise<FtpOperationInsertedItem[]> {
        return clientTx.any<FtpOperationInsertedItem>(
            PostgresClient.helpers().insert(items, FTP_OPERATION_ITEMS_COLUMNS.insert) +
                " returning id, source_path, destination_path"
        );
    }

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

    static async reset({ clientTx, operation_id }: FtpOperationItemsReset<ITask<unknown>>): Promise<void> {
        await clientTx.none("update ftp_operation_items set status = $2 where operation_id = $1", [
            operation_id,
            FTP_OPERATION_ITEM_STATUS.pending
        ]);
    }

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
