import type { ITask } from "pg-promise";
import type {
    Connection,
    ConnectionsByDevicesParams,
    DeleteConnectionsParams,
    WriteConnectionsParams
} from "../../../../types/connections/connections-model.js";
import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";
import CONNECTIONS_COLUMNS from "./columns.js";

const { getClient, helpers } = PostgresClient;
const { insert } = CONNECTIONS_COLUMNS;

/**
 * Connections table model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultConnectionsModel {
    private static readonly CLIENT = getClient();

    /**
     * Returns connections associated with devices
     *
     * @param params.devicesId Device identifiers
     * @returns Connections
     */
    static getByDevices({ devicesId }: ConnectionsByDevicesParams): Promise<Connection[]> {
        return DefaultConnectionsModel.CLIENT.any<Connection>(
            `select * from connections where device_id in ($1:list)`,
            [devicesId]
        );
    }

    /**
     * Inserts connections
     *
     * @param params.clientTx Transaction client
     * @param params.connections Connections
     * @returns Inserted connections
     */
    static insertMany({ clientTx, connections }: WriteConnectionsParams<ITask<unknown>>): Promise<Connection[]> {
        return clientTx.many<Connection>(helpers().insert(connections, insert) + " returning *");
    }

    /**
     * Updates connections
     *
     * @param params.clientTx Transaction client
     * @param params.connections Connections
     * @returns Updated connections
     */
    static updateMany({ clientTx, connections }: WriteConnectionsParams<ITask<unknown>>): Promise<Connection[]> {
        return clientTx.many<Connection>(
            helpers().update(connections, insert) +
                ` where t.device_id = v.device_id::uuid and t.ctype = v.ctype::connection_ctype_enum
                  returning t.*`
        );
    }

    /**
     * Deletes connections
     *
     * @param params.clientTx Transaction client
     * @param params.macs Connection MAC addresses
     * @returns Deleted connections
     */
    static deleteMany({ clientTx, macs }: DeleteConnectionsParams<ITask<unknown>>): Promise<Connection[]> {
        return clientTx.many<Connection>("delete from connections where mac in ($1:list) returning *", [macs]);
    }
}
