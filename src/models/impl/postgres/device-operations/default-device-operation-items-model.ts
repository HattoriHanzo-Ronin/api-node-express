import type { ITask } from "pg-promise";
import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";
import { DEVICE_OPERATION_ITEMS_COLUMNS } from "./columns.js";
import type {
    DeviceOperationItem,
    DeviceOperationItemId,
    DeviceOperationInsertedItem,
    DeviceOperationItemsByOperations,
    DeviceOperationItemsInsert,
    DeviceOperationItemStatusUpdate
} from "../../../../types/device-operations/device-operation-items-model.js";

/**
 * Default PostgreSQL device operation items model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDeviceOperationItemsModel {
    private static readonly CLIENT = PostgresClient.getClient();

    static async getByOperations({
        operationIds,
        clientTx
    }: DeviceOperationItemsByOperations<ITask<unknown>>): Promise<DeviceOperationItem[]> {
        return (clientTx ?? DefaultDeviceOperationItemsModel.CLIENT).any<DeviceOperationItem>(
            "select * from device_operation_items where operation_id = any($1::uuid[]) order by operation_id, position",
            [operationIds]
        );
    }

    static async insertMany({
        clientTx,
        items
    }: DeviceOperationItemsInsert<ITask<unknown>>): Promise<DeviceOperationInsertedItem[]> {
        const insert = PostgresClient.helpers().insert(items, DEVICE_OPERATION_ITEMS_COLUMNS.insert);
        return clientTx.any<DeviceOperationInsertedItem>(
            `with inserted as (${insert} returning id, position) select id, position from inserted order by position`
        );
    }

    static async updateStatus({
        id,
        status,
        clientTx
    }: DeviceOperationItemStatusUpdate<ITask<unknown>>): Promise<DeviceOperationItemId | null> {
        return (clientTx ?? DefaultDeviceOperationItemsModel.CLIENT).oneOrNone<DeviceOperationItemId>(
            "update device_operation_items set status = $2 where id = $1 returning id",
            [id, status]
        );
    }
}
