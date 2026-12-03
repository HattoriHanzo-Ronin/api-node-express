import type DevicesFacade from "../devices-facade.js";
import type {
    DevicesFacadeDependencies,
    MapDeviceResult,
    MapDevicesResult,
    RouterOperation,
    RouterRollback,
    UpdatedRouter
} from "../../types/devices/default-devices-facade.js";
import type {
    CloseDeviceRouterCpanelParams,
    CreateDeviceParams,
    CreateDeviceRouterCpanelParams,
    Device,
    NavigateDeviceRouterCpanelParams,
    UpdateDeviceFacadeParams
} from "../../types/devices/devices-facade.js";
import type { DeviceId, RouterIdParams } from "../../types/devices/devices-model.js";
import type { RouterAutomationSource } from "../../types/devices/devices-mapper.js";
import type { ConnectionData } from "../../types/connections/connections-model.js";
import type { RouterAutomationPayload } from "../../types/utils/router-automation.js";
import ApiError from "../../utils/error/api-error.js";
import { DEVICE_TYPE, SOCKET_ENTITY } from "../../config/constants.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";

const { deviceOperationCompleted, routerRollbackFailed: routerRollbackFailedEvent } = LOG_EVENT;
const { devices: devicesEntity, whitelist } = SOCKET_ENTITY;

const { routerCpanelNotRouter, routerAddFailed, routerDeleteFailed, routerRollbackFailed } = API_ERROR;

/**
 * Default devices facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDevicesFacade<Transaction> implements DevicesFacade {
    private static readonly LOGGER = Logger.getLogger(DefaultDevicesFacade);

    constructor(private readonly dependencies: DevicesFacadeDependencies<Transaction>) {}

    /**
     * Returns all devices
     *
     * @returns Devices and version
     */
    async getAll() {
        const [versionResult, result] = await Promise.all([
            this.dependencies.dataVersionsFacade.getById({ id: devicesEntity }),
            this.dependencies.devicesService.getAll()
        ]);
        const { version } = versionResult;
        return { version, data: await this.mapResult({ result }) };
    }

    /**
     * Returns a device by identifier
     *
     * @param params.id Device identifier
     * @returns Device
     */
    async getById({ id }: DeviceId) {
        const result = await this.dependencies.devicesService.getById({ id });
        return this.mapResult({ id, result });
    }

    /**
     * Returns devices allowed on a router
     *
     * @param params.routerId Router identifier
     * @returns Devices and versions
     */
    async getAllowedDevices({ routerId }: RouterIdParams) {
        const [version, result] = await Promise.all([
            this.getVersions(),
            this.dependencies.devicesService.getAllowedDevices({ routerId })
        ]);
        const { devices, connections } = this.dependencies.devicesMapper.createDeviceSource(result);
        const connectionsByDevice = this.dependencies.connectionsFacade.connectionsByDeviceToDomain({
            source: connections
        });
        return { version, data: this.dependencies.devicesMapper.devicesToDomain({ devices, connectionsByDevice }) };
    }

    /**
     * Returns devices not allowed on a router
     *
     * @param params.routerId Router identifier
     * @returns Devices and versions
     */
    async getNotAllowedDevices({ routerId }: RouterIdParams) {
        const [version, result] = await Promise.all([
            this.getVersions(),
            this.dependencies.devicesService.getNotAllowedDevices({ routerId })
        ]);
        const { devices, connections } = this.dependencies.devicesMapper.createDeviceSource(result);
        const connectionsByDevice = this.dependencies.connectionsFacade.connectionsByDeviceToDomain({
            source: connections
        });
        return { version, data: this.dependencies.devicesMapper.devicesToDomain({ devices, connectionsByDevice }) };
    }

    /**
     * Creates a router control panel session
     *
     * @param {CreateDeviceRouterCpanelParams["authUser"]} params.authUser Authenticated user
     * @param params.routerId Router identifier
     * @param params.language Viewer language
     * @param params.clientType Viewer client type
     * @param params.theme Viewer theme
     * @returns Router control panel session
     */
    async createRouterCpanel({ authUser, routerId, language, clientType, theme }: CreateDeviceRouterCpanelParams) {
        const router = await this.getById({ id: routerId });
        ApiError.handle([
            {
                condition: router.type !== DEVICE_TYPE.router,
                message: "El dispositivo no es un router",
                status: 400,
                apiError: routerCpanelNotRouter
            }
        ]);

        const { name, ip, admin_pass } = router;
        return this.dependencies.routerCpanel.create({
            ownerId: authUser.id,
            routerName: name,
            routerIp: ip!,
            routerPassword: admin_pass!,
            language,
            clientType,
            theme
        });
    }

    /**
     * Navigates a router control panel session
     *
     * @param {NavigateDeviceRouterCpanelParams["authUser"]} params.authUser Authenticated user
     * @param params.sessionId Session identifier
     * @param params.action Navigation action
     */
    async navigateRouterCpanel({ authUser, sessionId, action }: NavigateDeviceRouterCpanelParams) {
        await this.dependencies.routerCpanel.navigate({ sessionId, ownerId: authUser.id, action });
    }

    /**
     * Closes a router control panel session
     *
     * @param {CloseDeviceRouterCpanelParams["authUser"]} params.authUser Authenticated user
     * @param params.sessionId Session identifier
     */
    async closeRouterCpanel({ authUser, sessionId }: CloseDeviceRouterCpanelParams) {
        await this.dependencies.routerCpanel.close({ sessionId, ownerId: authUser.id });
    }

    /**
     * Creates a device
     *
     * @param params.device Device data
     * @returns Created device
     */
    async create({ device }: CreateDeviceParams) {
        const { result, versions } = await this.dependencies.tx(async (clientTx) => {
            const { connections, ...newDevice } = device;
            const result = await this.dependencies.devicesService.create({
                clientTx,
                device: newDevice
            });
            const deviceConnections = await this.dependencies.connectionsFacade.createMany({
                clientTx,
                deviceId: result.id,
                connections
            });
            const versions = await this.dependencies.dataVersionsFacade.getChanged({ clientTx });
            return {
                result: this.dependencies.devicesMapper.deviceToDomain({
                    source: result,
                    connections: deviceConnections
                }),
                versions
            };
        });
        this.dependencies.socketSessionsFacade.notify({ versions });
        DefaultDevicesFacade.LOGGER.info({
            event: deviceOperationCompleted,
            message: "Device operation completed",
            context: `Device: ${result.id}\nOperation: create`
        });
        return result;
    }

    /**
     * Updates a device
     *
     * @param params.data Device data
     * @returns Updated device
     */
    async update({ data }: UpdateDeviceFacadeParams) {
        const started = performance.now();
        const { id, connections, ...newData } = data;
        const { name: newDataName } = newData;
        const { connections: currentConnections, ...oldDevice } = await this.getById({
            id
        });
        let oldConnections = currentConnections;
        const { name: oldDeviceName } = oldDevice;
        const isNameUpdated = newDataName && newDataName !== oldDeviceName;
        const { result, versions } = await this.dependencies.tx(async (clientTx) => {
            const routers = connections || isNameUpdated ? await this.getAllowedRouters(id, clientTx) : [];
            const onlyUpdateConnections = Object.values(newData).every((value) => value === null) && connections;
            const result = onlyUpdateConnections
                ? oldDevice
                : await this.dependencies.devicesService.update({ clientTx, id, data: newData });
            const updateRouterWhitelist = async (connections: ConnectionData[]) => {
                const callback: RouterOperation = async ({ key, addDevice, delDevice, routerImpl }) => {
                    await routerImpl.delete({ key, ...delDevice });
                    await routerImpl.create({ key, ...addDevice });
                };
                const rollbackCallback: RouterRollback = async ({ key, addDevice, delDevice, routerImpl }) => {
                    await routerImpl.delete({ key, ...delDevice });
                    await routerImpl.create({ key, ...addDevice, name: oldDeviceName });
                };
                const device = this.dependencies.devicesMapper.deviceToDomain({ source: result, connections });
                await this.executeRouterOperation(device, routers, callback, rollbackCallback);
            };
            const excludeProcessedConnections = (connections: ConnectionData[]) => {
                return oldConnections.filter(
                    ({ ctype }) => !connections.some(({ ctype: connectionCtype }) => ctype === connectionCtype)
                );
            };
            const connectionChanges = connections
                ? await this.dependencies.connectionsFacade.update({
                      clientTx,
                      deviceId: result.id,
                      connections,
                      oldConnections
                  })
                : undefined;
            const versions = await this.dependencies.dataVersionsFacade.getChanged({ clientTx });
            const { deletedConnections, updatedConnections } = connectionChanges ?? {};
            if (deletedConnections) {
                const device = this.dependencies.devicesMapper.deviceToDomain({
                    source: result,
                    connections: deletedConnections
                });
                await this.deleteRouterWhitelist(device, routers);
                oldConnections = excludeProcessedConnections(deletedConnections);
            }

            if (updatedConnections) {
                await updateRouterWhitelist(updatedConnections);
                oldConnections = excludeProcessedConnections(updatedConnections);
            }

            if (isNameUpdated) {
                await updateRouterWhitelist(oldConnections.map((connection) => ({ device_id: id, ...connection })));
            }

            return { result, versions };
        });
        this.dependencies.socketSessionsFacade.notify({ versions });
        const device = await this.mapResult({ id, result });
        DefaultDevicesFacade.LOGGER.info({
            event: deviceOperationCompleted,
            message: "Device operation completed",
            context: `Device: ${id}\nOperation: update\nDuration: ${performance.now() - started} ms`
        });
        return device;
    }

    /**
     * Deletes a device
     *
     * @param params.id Device identifier
     * @returns Device identifier
     */
    async delete({ id }: DeviceId) {
        const started = performance.now();
        const device = await this.getById({ id });
        const deletion = await this.dependencies.tx(async (clientTx) => {
            const routers = await this.getAllowedRouters(id, clientTx);
            const result = await this.dependencies.devicesService.delete({ id, clientTx });
            if (result === null) {
                return null;
            }

            const versions = await this.dependencies.dataVersionsFacade.getChanged({ clientTx });
            await this.deleteRouterWhitelist(device, routers);
            return { result, versions };
        });
        if (deletion === null) {
            return { id };
        }

        const { result, versions } = deletion;
        this.dependencies.socketSessionsFacade.notify({ versions });
        DefaultDevicesFacade.LOGGER.info({
            event: deviceOperationCompleted,
            message: "Device operation completed",
            context: `Device: ${id}\nOperation: delete\nDuration: ${performance.now() - started} ms`
        });
        return result;
    }

    private async executeRouterOperation(
        { id, name, connections }: Device,
        routers: RouterAutomationSource[],
        callback: RouterOperation,
        rollbackCallback: RouterRollback
    ): Promise<void> {
        const updatedRouters = new Map<string, UpdatedRouter>();
        let currentMac;
        for (const router of routers) {
            const { id: routerId, name: routerName, connections: oldConnections } = router;
            try {
                const routerImpl = new this.dependencies.routerAutomation({
                    router: router as RouterAutomationPayload
                });
                for (const { mac: oldMac, key, ctype } of oldConnections) {
                    const allowedDevice = connections.find(({ ctype: connectionCtype }) => connectionCtype === ctype);
                    if (allowedDevice) {
                        const addDevice = { mac: allowedDevice.mac, name };
                        const delDevice = { mac: oldMac };
                        currentMac = oldMac;
                        await callback({ key, addDevice, delDevice, routerImpl });
                        let updatedRouter = updatedRouters.get(routerName);
                        if (!updatedRouter) {
                            updatedRouter = { routerId, routerImpl, updatedMacs: [] };
                            updatedRouters.set(routerName, updatedRouter);
                        }

                        updatedRouter.updatedMacs.push({ key, addDevice, delDevice });
                    }
                }
            } catch (err) {
                const addFailed = err instanceof ApiError && err.code === routerAddFailed;
                const affectedRouters = addFailed ? [routerName] : [];
                const restoredRouters: string[] = [];
                for (const [routerName, { routerId, routerImpl, updatedMacs }] of updatedRouters) {
                    let currentMac;
                    try {
                        for (const { key, addDevice, delDevice } of updatedMacs) {
                            currentMac = delDevice.mac;
                            await rollbackCallback({
                                key,
                                addDevice: delDevice,
                                delDevice: addDevice,
                                routerImpl
                            });
                        }
                        restoredRouters.push(routerName);
                    } catch (error) {
                        for (const pendingRouter of updatedRouters.keys()) {
                            if (!restoredRouters.includes(pendingRouter) && pendingRouter !== routerName) {
                                affectedRouters.push(pendingRouter);
                            }
                        }

                        const message =
                            `Error al tratar de recuperar la mac ${currentMac} en el router ${routerName}\n` +
                            `Routers afectados: ${affectedRouters.join(", ")}`;
                        DefaultDevicesFacade.LOGGER.warn({
                            event: routerRollbackFailedEvent,
                            message: "Router whitelist rollback failed",
                            context: `Router: ${routerId}\nDevice: ${id}\nOther affected routers: ${affectedRouters.join(", ") || "none"}`
                        });
                        ApiError.handle([
                            {
                                condition:
                                    error instanceof ApiError &&
                                    (error.code === routerAddFailed || error.code === routerDeleteFailed),
                                message,
                                apiError: routerRollbackFailed,
                                cause: error
                            }
                        ]);
                        throw error;
                    }
                }
                const message =
                    `Error al actualizar la mac ${currentMac}, ha quedado eliminada de la lista en el router ${routerName}` +
                    ` debe restaurarla de forma manual`;
                ApiError.handle([
                    {
                        condition: addFailed,
                        execute: () => {
                            DefaultDevicesFacade.LOGGER.warn({
                                event: routerRollbackFailedEvent,
                                message: "Router whitelist entry could not be restored",
                                context: `Router: ${routerId}\nDevice: ${id}\nOther affected routers: none`
                            });
                        },
                        message,
                        apiError: routerAddFailed,
                        cause: err
                    }
                ]);
                throw err;
            }
        }
    }

    private async deleteRouterWhitelist(device: Device, routers: RouterAutomationSource[]): Promise<void> {
        const callback: RouterOperation = ({ key, delDevice, routerImpl }) => routerImpl.delete({ key, ...delDevice });
        const rollbackCallback: RouterRollback = async ({ key, addDevice, routerImpl }) => {
            await routerImpl.create({ key, ...addDevice, name: device.name });
        };
        await this.executeRouterOperation(device, routers, callback, rollbackCallback);
    }

    private async getAllowedRouters(id: DeviceId["id"], clientTx: Transaction): Promise<RouterAutomationSource[]> {
        const source = await this.dependencies.devicesService.getRoutersByAllowedDevice({
            allowedDeviceId: id,
            clientTx
        });
        return this.dependencies.devicesMapper.routersToAutomation(source);
    }

    private async getVersions(): Promise<Record<string, string>> {
        return this.dependencies.dataVersionsFacade.getById({ id: [devicesEntity, whitelist] });
    }

    private async mapResult(params: MapDeviceResult): Promise<Device>;
    private async mapResult(params: MapDevicesResult): Promise<Device[]>;
    private async mapResult(params: MapDeviceResult | MapDevicesResult): Promise<Device | Device[]> {
        if (params.id !== undefined) {
            const { id, result } = params;
            const connections = await this.dependencies.connectionsFacade.getByDevices({ devicesId: [id] });
            return this.dependencies.devicesMapper.deviceToDomain({
                source: result,
                connections: connections.get(id) ?? []
            });
        }

        const { result } = params;
        if (result.length === 0) {
            return this.dependencies.devicesMapper.devicesToDomain({ devices: result, connectionsByDevice: new Map() });
        }

        const connections = await this.dependencies.connectionsFacade.getByDevices({
            devicesId: result.map(({ id }) => id)
        });
        return this.dependencies.devicesMapper.devicesToDomain({ devices: result, connectionsByDevice: connections });
    }
}
