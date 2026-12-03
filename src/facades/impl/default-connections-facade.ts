import type ConnectionsFacade from "../connections-facade.js";
import type { ConnectionsFacadeDependencies } from "../../types/connections/default-connections-facade.js";
import type { ConnectionsByDevicesParams } from "../../types/connections/connections-model.js";
import type {
    ConnectionsSourceParams,
    CreateConnectionsParams,
    UpdateConnectionsParams
} from "../../types/connections/connections-facade.js";

/**
 * Default connections facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultConnectionsFacade<Transaction> implements ConnectionsFacade<Transaction> {
    constructor(private readonly dependencies: ConnectionsFacadeDependencies<Transaction>) {}

    /**
     * Returns connections by device identifier
     *
     * @param params.devicesId Device identifiers
     * @returns Connections by device
     */
    async getByDevices({ devicesId }: ConnectionsByDevicesParams) {
        const source = await this.dependencies.connectionsService.getByDevices({ devicesId });
        return this.dependencies.connectionsMapper.connectionsByDeviceToDomain(source);
    }

    /**
     * Maps connections by device identifier
     *
     * @param params.source Persistence connections
     * @returns Connections by device
     */
    connectionsByDeviceToDomain({ source }: ConnectionsSourceParams) {
        return this.dependencies.connectionsMapper.connectionsByDeviceToDomain(source);
    }

    /**
     * Creates device connections
     *
     * @param params.clientTx Transaction client
     * @param params.deviceId Device identifier
     * @param params.connections Device connections
     * @returns Created connections
     */
    async createMany({ clientTx, deviceId, connections }: CreateConnectionsParams<Transaction>) {
        const source = await this.dependencies.connectionsService.createMany({
            clientTx,
            connections: this.dependencies.connectionsMapper.connectionsToPersistence({ deviceId, connections })
        });
        return this.dependencies.connectionsMapper.connectionsToDomain(source);
    }

    /**
     * Updates device connections
     *
     * @param params.clientTx Transaction client
     * @param params.deviceId Device identifier
     * @param params.connections Device connections
     * @param params.oldConnections Current connections
     * @returns Updated connections
     */
    async update({ clientTx, deviceId, connections, oldConnections }: UpdateConnectionsParams<Transaction>) {
        const source = await this.dependencies.connectionsService.update({
            clientTx,
            connections: this.dependencies.connectionsMapper.connectionsToPersistence({ deviceId, connections }),
            oldConnections: this.dependencies.connectionsMapper.connectionsToPersistence({
                deviceId,
                connections: oldConnections
            })
        });
        return Object.fromEntries(
            Object.entries(source).map(([key, result]) => {
                return [key, this.dependencies.connectionsMapper.connectionsToDomain(result)];
            })
        );
    }
}
