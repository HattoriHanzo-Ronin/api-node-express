import type { Connection, ConnectionData } from "../../types/connections/connections-model.js";
import type { ConnectionsToPersistenceParams } from "../../types/connections/connections-mapper.js";

/**
 * Maps connection data between domain and persistence representations
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultConnectionsMapper {
    /**
     * Maps persistence connections to the domain model
     *
     * @param source Persistence connections
     * @returns Domain connections
     */
    static connectionsToDomain(source: Connection[]): ConnectionData[] {
        return source.map(({ mac, ctype }) => ({ mac, ctype }));
    }

    /**
     * Maps connections by device identifier
     *
     * @param source Persistence connections
     * @returns Connections by device
     */
    static connectionsByDeviceToDomain(source: Connection[]): Map<string, ConnectionData[]> {
        const connectionsByDevice = new Map<string, Connection[]>();
        for (const connection of source) {
            const { device_id: deviceId } = connection;
            const connections = connectionsByDevice.get(deviceId) ?? [];
            connections.push(connection);
            connectionsByDevice.set(deviceId, connections);
        }
        return new Map(
            [...connectionsByDevice].map(([deviceId, connections]) => {
                return [deviceId, DefaultConnectionsMapper.connectionsToDomain(connections)];
            })
        );
    }

    /**
     * Maps connections to persistence rows
     *
     * @param params.deviceId Device identifier
     * @param params.connections Domain connections
     * @returns Persistence connections
     */
    static connectionsToPersistence({ deviceId, connections }: ConnectionsToPersistenceParams): Connection[] {
        return connections.map((connection) => ({ device_id: deviceId, ...connection }));
    }
}
