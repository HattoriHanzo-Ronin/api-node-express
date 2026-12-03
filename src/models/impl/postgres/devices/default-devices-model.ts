import type { ITask } from "pg-promise";
import type {
    AllowedDevice,
    AllowedDeviceIdParams,
    Device,
    DeleteDeviceParams,
    DeviceId,
    InsertDeviceParams,
    RouterAllowedDevice,
    RouterIdParams,
    UpdateDeviceParams
} from "../../../../types/devices/devices-model.js";
import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";
import PostgresDbUtils from "../../../../utils/postgres-db-utils.js";
import devicesColumns from "./columns.js";

const { insert, update, allowedInfo, routerInfo } = devicesColumns;
const { columnsWithAlias } = PostgresDbUtils;

/**
 * Default PostgreSQL devices model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDevicesModel {
    private static readonly CLIENT = PostgresClient.getClient();

    /**
     * Returns all devices
     *
     * @returns Devices
     */
    static async getAll() {
        return DefaultDevicesModel.CLIENT.any<Device>(`select * from devices`);
    }

    /**
     * Returns a device by identifier
     *
     * @param params.id Device identifier
     * @returns Device or null
     */
    static async getById({ id }: DeviceId) {
        return DefaultDevicesModel.CLIENT.oneOrNone<Device>("select * from devices where id = $1", [id]);
    }

    /**
     * Returns devices allowed on a router
     *
     * @param params.routerId Router identifier
     * @returns Allowed devices
     */
    static async getAllowedDevices({ routerId }: RouterIdParams) {
        return DefaultDevicesModel.CLIENT.any<AllowedDevice>(
            `select ${columnsWithAlias(allowedInfo, "d")}, c.ctype, c.mac
             from devices d
             join connections c on c.device_id = d.id
             join whitelist w on c.mac = w.connection_mac
             where w.router_id = $1`,
            [routerId]
        );
    }

    /**
     * Returns devices not allowed on a router
     *
     * @param params.routerId Router identifier
     * @returns Devices not allowed on the router
     */
    static async getNotAllowedDevices({ routerId }: RouterIdParams) {
        return DefaultDevicesModel.CLIENT.any<AllowedDevice>(
            `select ${columnsWithAlias(allowedInfo, "d")}, c.ctype, c.mac
             from devices d
             join connections c on c.device_id = d.id
             left join whitelist w on c.mac = w.connection_mac and w.router_id = $1
             where w.connection_mac is null`,
            [routerId]
        );
    }

    /**
     * Returns routers associated with an allowed device
     *
     * @param params.allowedDeviceId Device identifier
     * @param [params.clientTx] Transaction client
     * @returns Associated routers
     */
    static async getRoutersByAllowedDevice({ allowedDeviceId, clientTx }: AllowedDeviceIdParams<ITask<unknown>>) {
        return (clientTx ?? DefaultDevicesModel.CLIENT).any<RouterAllowedDevice>(
            `select ${columnsWithAlias(routerInfo, "d")}, c.ctype, c.mac, w.key
             from devices d
             join whitelist w on w.router_id = d.id
             join connections c on c.mac = w.connection_mac
             where c.device_id = $1`,
            [allowedDeviceId]
        );
    }

    /**
     * Inserts a device
     *
     * @param params.clientTx Transaction client
     * @param params.device Device data
     * @returns Inserted device
     */
    static async insert({ clientTx, device }: InsertDeviceParams<ITask<unknown>>) {
        return clientTx.one<Device>(PostgresClient.helpers().insert(device, insert) + " returning *");
    }

    /**
     * Updates a device
     *
     * @param params.clientTx Transaction client
     * @param params.id Device identifier
     * @param params.data Device data
     * @returns Updated device or null
     */
    static async update({ clientTx, id, data }: UpdateDeviceParams<ITask<unknown>>) {
        return clientTx.oneOrNone<Device>(
            PostgresClient.helpers().update(data, update) + " where id = $1 returning *",
            [id]
        );
    }

    /**
     * Deletes a device
     *
     * @param params.id Device identifier
     * @param [params.clientTx] Transaction client
     * @returns Deleted device identifier or null
     */
    static async delete({ id, clientTx }: DeleteDeviceParams<ITask<unknown>>) {
        return (clientTx ?? DefaultDevicesModel.CLIENT).oneOrNone<DeviceId>(
            "delete from devices where id = $1 returning id",
            [id]
        );
    }
}
