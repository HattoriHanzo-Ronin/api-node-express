import type DevicesMapper from "../devices-mapper.js";
import type { DevicesMapperDependencies } from "../../types/devices/default-devices-mapper.js";
import type {
    DeviceMapperParams,
    DevicesMapperParams,
    DeviceWithoutConnections,
    RouterAutomationSource
} from "../../types/devices/devices-mapper.js";
import type { AllowedDevice, RouterAllowedDevice } from "../../types/devices/devices-model.js";
import type { Connection } from "../../types/connections/connections-model.js";
import type { RouterAutomationPayload } from "../../types/utils/router-automation.js";

/**
 * Default devices mapper
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDevicesMapper implements DevicesMapper {
    private readonly routerAutomation: DevicesMapperDependencies["routerAutomation"];

    constructor({ routerAutomation }: DevicesMapperDependencies) {
        this.routerAutomation = routerAutomation;
    }

    /**
     * Separates devices and connections from persistence rows
     *
     * @param source Device persistence rows
     * @returns Devices and connections
     */
    createDeviceSource(source: AllowedDevice[]) {
        const connections: Connection[] = [];
        const deviceIds = new Set<string>();
        const devices = source
            .map(({ ctype, mac, ...device }) => {
                connections.push({ device_id: device.id, ctype, mac });
                return device;
            })
            .filter(({ id }) => {
                if (deviceIds.has(id)) {
                    return false;
                }

                deviceIds.add(id);
                return true;
            });
        return { devices, connections };
    }

    /**
     * Maps persistence routers to automation sources
     *
     * @param source Router persistence rows
     * @returns Router automation sources
     */
    routersToAutomation(source: RouterAllowedDevice[]) {
        const routers = new Map<string, RouterAutomationSource>();
        for (const row of source) {
            const { ctype, mac, key, ...router } = row;
            let routerEntry = routers.get(router.id);
            if (!routerEntry) {
                routerEntry = { ...router, connections: [] };
                routers.set(router.id, routerEntry);
            }

            routerEntry.connections.push({ ctype, mac, key });
        }
        return [...routers.values()];
    }

    /**
     * Maps a persisted device to the domain model
     *
     * @param params.source Persisted device
     * @param params.connections Device connections
     * @returns Device
     */
    deviceToDomain({ source, connections }: DeviceMapperParams) {
        const device = Object.fromEntries(
            Object.entries(source).filter(([, value]) => value !== null)
        ) as DeviceWithoutConnections;
        if (!device.mac_filter) {
            return { ...device, connections };
        }

        const routerImpl = new this.routerAutomation({ router: device as RouterAutomationPayload });
        return { ...device, capabilities: routerImpl.getCapabilities(), connections };
    }

    /**
     * Maps persisted devices to the domain model
     *
     * @param params.devices Persisted devices
     * @param params.connectionsByDevice Connections by device identifier
     * @returns Devices
     */
    devicesToDomain({ devices, connectionsByDevice }: DevicesMapperParams) {
        return devices.map((device) => {
            return this.deviceToDomain({ source: device, connections: connectionsByDevice.get(device.id) ?? [] });
        });
    }
}
