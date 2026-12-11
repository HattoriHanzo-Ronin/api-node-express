import type { ITask } from "pg-promise";
import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";
import PostgresDbUtils from "../../../../utils/postgres-db-utils.js";
import { DEVICE_OPERATION_ITEM_STATUS } from "../../../../config/constants.js";
import { DEVICE_OPERATIONS_COLUMNS } from "./columns.js";
import type {
    DeviceOperation,
    DeviceOperationId,
    DeviceOperationRead,
    DeviceOperationInsert,
    DeviceOperationStatus,
    DeviceOperationStatusRead,
    DeviceOperationStatusUpdate,
    DeviceOperationsFilter
} from "../../../../types/device-operations/device-operations-model.js";

/**
 * Default PostgreSQL device operations model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDeviceOperationsModel {
    private static readonly CLIENT = PostgresClient.getClient();

    static async getById({ id, clientTx }: DeviceOperationRead<ITask<unknown>>): Promise<DeviceOperation | null> {
        return (clientTx ?? DefaultDeviceOperationsModel.CLIENT).oneOrNone<DeviceOperation>(
            "select * from device_operations where id = $1",
            [id]
        );
    }

    static async getAll({
        deviceId,
        statuses,
        type,
        routerId,
        failedItemsOnly,
        pagination
    }: DeviceOperationsFilter): Promise<DeviceOperation[]> {
        const conditions = PostgresDbUtils.buildWhere({ device_id: deviceId, status: statuses, type });
        const { values } = conditions;
        if (routerId || failedItemsOnly) {
            const filters = ["operation_id = device_operations.id"];
            if (routerId) {
                values.push(routerId);
                filters.push(`router_id = $${values.length}`);
            }

            if (failedItemsOnly) {
                values.push(DEVICE_OPERATION_ITEM_STATUS.failed);
                filters.push(`status = $${values.length}`);
            }

            conditions.where += `${conditions.where ? " and " : "where "}exists (select 1 from device_operation_items where ${filters.join(" and ")})`;
        }

        const { where } = conditions;
        const query = `select * from device_operations${where ? ` ${where}` : ""}`;
        const { CLIENT } = DefaultDeviceOperationsModel;
        if (!pagination) {
            return CLIENT.any<DeviceOperation>(`${query} order by created_at, id`, values);
        }

        const { bounds, values: pageValues } = PostgresDbUtils.buildPagination(pagination, values);
        return CLIENT.any<DeviceOperation>(`${query} order by created_at desc, id desc ${bounds}`, pageValues);
    }

    static async insert({ clientTx, operation }: DeviceOperationInsert<ITask<unknown>>): Promise<DeviceOperationId> {
        const insert = PostgresClient.helpers().insert(operation, DEVICE_OPERATIONS_COLUMNS.insert);
        return clientTx.one<DeviceOperationId>(`${insert} returning id`);
    }

    static async getStatusForUpdate({
        clientTx,
        id
    }: DeviceOperationStatusRead<ITask<unknown>>): Promise<DeviceOperationStatus | null> {
        const operation = await clientTx.oneOrNone<Pick<DeviceOperation, "status">>(
            "select status from device_operations where id = $1 for update",
            [id]
        );
        return operation?.status ?? null;
    }

    static async updateStatus({
        id,
        status,
        clientTx
    }: DeviceOperationStatusUpdate<ITask<unknown>>): Promise<DeviceOperationId | null> {
        return (clientTx ?? DefaultDeviceOperationsModel.CLIENT).oneOrNone<DeviceOperationId>(
            "update device_operations set status = $2 where id = $1 returning id",
            [id, status]
        );
    }
}
