import type DevicesFacade from "../devices-facade.js";
import type {
    DeviceDeleteWrite,
    DeviceMutation,
    DeviceMutationResult,
    DeviceUpdateWrite,
    DeviceReconciliation,
    DeviceRollbackFailure,
    DeviceRouterAction,
    DeviceRouterAutomations,
    DeviceRouterItem,
    DeviceRouterItems,
    DeviceRouterPlan,
    DevicesFacadeDependencies,
    MapDeviceResult,
    MapDevicesResult,
    PersistedDeviceMutation,
    RouterMutation,
    WhitelistWrite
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
import type { DeviceOperationItem } from "../../types/device-operations/device-operation-items-model.js";
import type {
    DeviceOperationStatus,
    DeviceOperationStatusUpdate
} from "../../types/device-operations/device-operations-model.js";
import type RouterAutomation from "../../utils/devices-routers/automation/router-automation.js";
import type { AddAllowParams, DeleteAllowParams, RouterWhitelistEntry } from "../../types/utils/router-automation.js";
import type { ChangeWhitelistParams } from "../../types/whitelist/whitelist-facade.js";
import ApiError from "../../utils/error/api-error.js";
import {
    ACTIVE_DEVICE_OPERATION_STATUSES,
    DEVICE_OPERATION_ITEM_ACTION,
    DEVICE_OPERATION_ITEM_STATUS,
    DEVICE_OPERATION_STATUS,
    DEVICE_OPERATION_TYPE,
    DEVICE_TYPE,
    SOCKET_ENTITY
} from "../../config/constants.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";

const {
    backgroundFailed,
    databaseOperationFailed,
    deviceOperationCompleted,
    routerRollbackFailed: routerRollbackFailedEvent
} = LOG_EVENT;
const { add, delete: remove } = DEVICE_OPERATION_ITEM_ACTION;
const { pending, inProgress, completed, rollingBack, rolledBack, failed } = DEVICE_OPERATION_STATUS;
const {
    pending: itemPending,
    inProgress: itemInProgress,
    completed: itemCompleted,
    rollingBack: itemRollingBack,
    rolledBack: itemRolledBack,
    failed: itemFailed
} = DEVICE_OPERATION_ITEM_STATUS;
const { update: updateOperation, delete: deleteOperation, whitelistCreate, whitelistDelete } = DEVICE_OPERATION_TYPE;
const { devices: devicesEntity, whitelist } = SOCKET_ENTITY;

const {
    deviceNotFound,
    deviceOperationInProgress,
    connectionMacMismatch,
    internalError,
    routerCpanelNotRouter,
    routerImplementationNotFound,
    routerAddFailed,
    routerDeleteFailed,
    routerRollbackFailed,
    whitelistAlreadyAllowed,
    whitelistRouterNotFound
} = API_ERROR;

/**
 * Default devices facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDevicesFacade<Transaction> implements DevicesFacade {
    private static readonly LOGGER = Logger.getLogger(DefaultDevicesFacade);

    private readonly activeMutations = new Map<string, Promise<unknown>>();
    private readonly activeRouters = new Set<string>();

    constructor(private readonly dependencies: DevicesFacadeDependencies<Transaction>) {}

    async getAll() {
        const [versionResult, result] = await Promise.all([
            this.dependencies.dataVersionsFacade.getById({ id: devicesEntity }),
            this.dependencies.devicesService.getAll()
        ]);
        const { version } = versionResult;
        return { version, data: await this.mapResult({ result }) };
    }

    async getById({ id }: DeviceId) {
        const result = await this.dependencies.devicesService.getById({ id });
        return this.mapResult({ id, result });
    }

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

    async navigateRouterCpanel({ authUser, sessionId, action }: NavigateDeviceRouterCpanelParams) {
        await this.dependencies.routerCpanel.navigate({ sessionId, ownerId: authUser.id, action });
    }

    async closeRouterCpanel({ authUser, sessionId }: CloseDeviceRouterCpanelParams) {
        await this.dependencies.routerCpanel.close({ sessionId, ownerId: authUser.id });
    }

    async create({ device }: CreateDeviceParams) {
        const started = performance.now();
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
            context: `Device: ${result.id}\nOperation: create\nDuration: ${performance.now() - started} ms`
        });
        return result;
    }

    async update({ data }: UpdateDeviceFacadeParams) {
        const { id } = data;
        return this.runDeviceMutation({ id, execute: () => this.updateDevice({ data }) });
    }

    async delete({ id }: DeviceId) {
        return this.runDeviceMutation({ id, execute: () => this.deleteDevice({ id }) });
    }

    async changeWhitelist(params: ChangeWhitelistParams) {
        const {
            routerId,
            allowedDevice: { id }
        } = params;
        return this.runDeviceMutation({
            id,
            execute: () => {
                return this.withRouterMutation({
                    deviceId: id,
                    routerIds: [routerId],
                    execute: () => this.changeWhitelistEntry(params)
                });
            }
        });
    }

    async recoverOperations() {
        const { deviceOperationsFacade, devicesService, tx } = this.dependencies;
        const operations = await deviceOperationsFacade.getAll({ statuses: ACTIVE_DEVICE_OPERATION_STATUSES });
        for (const operation of operations) {
            const { id, device_id, items, type, device_data } = operation;
            const whitelistOperation = type === whitelistCreate || type === whitelistDelete;
            if (type !== updateOperation && type !== deleteOperation && !whitelistOperation) {
                continue;
            }

            const started = performance.now();
            try {
                await this.activeMutations.get(device_id)?.catch(() => undefined);
                const status = await tx((clientTx) => deviceOperationsFacade.getStatusForUpdate({ id, clientTx }));
                if (!status || !ACTIVE_DEVICE_OPERATION_STATUSES.some((active) => active === status)) {
                    continue;
                }

                ApiError.handle([
                    {
                        condition: status !== rollingBack && type === updateOperation && !device_data,
                        message: "La operación no contiene los datos de la edición",
                        apiError: internalError
                    }
                ]);
                const previous = await devicesService.getById({ id: device_id });
                const routers = whitelistOperation
                    ? [await this.getWhitelistRecoveryRouter({ items, connections: device_data?.connections })]
                    : await this.getAllowedRouters({ id: device_id });
                const context = {
                    operation,
                    oldName: whitelistOperation ? (device_data?.name ?? previous.name) : previous.name,
                    newName: device_data?.name ?? previous.name,
                    routers,
                    items: this.resolveRouterItems({ items, routers, connections: device_data?.connections }),
                    automations: new Map<string, RouterAutomation>()
                };
                if (status === pending) {
                    await this.saveOperationStatus({ id, status: inProgress });
                }

                const failure = await this.reconcileRouterActions({
                    ...context,
                    mode: status === rollingBack ? "restore" : "resume"
                });
                if (failure) {
                    if (status !== rollingBack) {
                        await this.reconcileRouterActions({ ...context, mode: "restore" });
                    }

                    continue;
                }

                if (status !== rollingBack) {
                    const device =
                        type === updateOperation ? await this.mapResult({ id: device_id, result: previous }) : null;
                    const result = await this.finishPersistedMutation<DeviceMutationResult<unknown> | null>({
                        ...context,
                        type,
                        execute: (clientTx) => {
                            if (type === updateOperation) {
                                return this.writeDeviceUpdate({ clientTx, data: device_data!, previous: device! });
                            }

                            if (type === deleteOperation) {
                                return this.writeDeviceDelete({ clientTx, id: device_id, persisted: true });
                            }

                            const [item] = context.items;
                            const { mac } = this.getRouterAction(item);
                            return this.writeWhitelist({ clientTx, type, item, mac });
                        }
                    });
                    if (result) {
                        this.dependencies.socketSessionsFacade.notify({ versions: result.versions });
                    }
                }

                DefaultDevicesFacade.LOGGER.info({
                    event: LOG_EVENT.deviceOperationRecovered,
                    message:
                        status === rollingBack ? "Device operation rollback recovered" : "Device operation recovered",
                    context: `Device: ${device_id}\nOperation: ${type.toLowerCase()}\noperationId: ${id}\nDuration: ${performance.now() - started} ms`
                });
            } catch (error) {
                DefaultDevicesFacade.LOGGER.error({
                    event: backgroundFailed,
                    message: "Device operation recovery failed",
                    context: `Device: ${device_id}\noperationId: ${id}`,
                    error
                });
            }
        }
    }

    private async changeWhitelistEntry({
        routerId,
        allowedDevice: { id, mac },
        add: adding,
        onPrepared
    }: ChangeWhitelistParams): Promise<boolean> {
        const { name, connections } = await this.getById({ id });
        const connection = connections.find(({ mac: connectionMac }) => connectionMac === mac);
        ApiError.handle([
            {
                condition: !connection,
                message: "La mac no pertenece al dispositivo especificado",
                status: 400,
                apiError: connectionMacMismatch
            }
        ]);
        const router = await this.getWhitelistRouter({ id: routerId });
        const allowed = await this.getAllowedRouters({ id });
        const entry = allowed
            .find(({ id }) => id === routerId)
            ?.connections.find(({ mac: allowedMac }) => allowedMac === mac);
        ApiError.handle([
            {
                condition: adding && entry !== undefined,
                message: "El dispositivo ya se encuentra autorizado",
                status: 400,
                apiError: whitelistAlreadyAllowed
            }
        ]);
        if (!adding && !entry) {
            return false;
        }

        const selectedConnection = connection!;
        const routers = [router];
        const automations = new Map<string, RouterAutomation>();
        const automation = this.getRouterAutomation({ id: routerId, routers, automations });
        const { whitelistService, socketSessionsFacade } = this.dependencies;
        const key = entry
            ? entry.key
            : await whitelistService.getKey({
                  routerId,
                  generateKey: (keys) => automation.generateKey({ keys })
              });
        router.connections.push({ ...selectedConnection, key });
        const type = adding ? whitelistCreate : whitelistDelete;
        const item = { router_id: routerId, ctype: selectedConnection.ctype, key, action: adding ? add : remove };
        const { versions } = await this.executePersistedMutation({
            operation: { device_id: id, type, device_data: { name, connections: [selectedConnection] } },
            onPrepared,
            oldName: name,
            routers,
            actions: [item],
            automations,
            execute: (clientTx) => this.writeWhitelist({ clientTx, type, item, mac })
        });
        socketSessionsFacade.notify({ versions });
        return true;
    }

    private async updateDevice({ data }: UpdateDeviceFacadeParams): Promise<Device> {
        const started = performance.now();
        let operationId: string | undefined;
        const { id, ...deviceData } = data;
        const { connections, name: newName } = deviceData;
        const previous = await this.getById({ id });
        const { name: oldName, connections: oldConnections } = previous;
        const nameChanged = Boolean(newName && newName !== oldName);
        const routers = connections || nameChanged ? await this.getAllowedRouters({ id }) : [];
        const actions = this.planRouterActions({ routers, connections: connections ?? oldConnections, nameChanged });
        const { result, versions } = await this.persistDeviceMutation({
            operation: { device_id: id, type: updateOperation, device_data: deviceData },
            onPrepared: (id) => {
                operationId = id;
            },
            oldName,
            routers,
            actions,
            execute: (clientTx) => this.writeDeviceUpdate({ clientTx, data: deviceData, previous })
        });
        this.dependencies.socketSessionsFacade.notify({ versions });
        const device = await this.mapResult({ id, result });
        DefaultDevicesFacade.LOGGER.info({
            event: deviceOperationCompleted,
            message: "Device operation completed",
            context: `Device: ${id}\nOperation: update${operationId ? `\noperationId: ${operationId}` : ""}\nDuration: ${performance.now() - started} ms`
        });
        return device;
    }

    private async deleteDevice({ id }: DeviceId): Promise<DeviceId> {
        const started = performance.now();
        let operationId: string | undefined;
        const { name } = await this.getById({ id });
        const operations = await this.dependencies.deviceOperationsFacade.getAll({
            statuses: ACTIVE_DEVICE_OPERATION_STATUSES
        });
        this.checkMutationAvailability(operations.some(({ items }) => items.some(({ router_id }) => router_id === id)));
        const routers = await this.getAllowedRouters({ id });
        const actions = this.planRouterActions({ routers, connections: [], nameChanged: false });
        const deletion = await this.persistDeviceMutation({
            operation: { device_id: id, type: deleteOperation },
            onPrepared: (id) => {
                operationId = id;
            },
            oldName: name,
            routers,
            actions,
            execute: (clientTx) => this.writeDeviceDelete({ clientTx, id, persisted: actions.length > 0 })
        });
        if (deletion === null) {
            return { id };
        }

        const { result, versions } = deletion;
        this.dependencies.socketSessionsFacade.notify({ versions });
        DefaultDevicesFacade.LOGGER.info({
            event: deviceOperationCompleted,
            message: "Device operation completed",
            context: `Device: ${id}\nOperation: delete${operationId ? `\noperationId: ${operationId}` : ""}\nDuration: ${performance.now() - started} ms`
        });
        return result;
    }

    private async writeDeviceUpdate({
        clientTx,
        data: { connections, ...data },
        previous: { connections: oldConnections, ...device }
    }: DeviceUpdateWrite<Transaction>): Promise<DeviceMutationResult<Omit<Device, "connections">>> {
        const { id } = device;
        const { devicesService, connectionsFacade, dataVersionsFacade } = this.dependencies;
        const onlyUpdateConnections = connections && Object.values(data).every((value) => value === null);
        const result = onlyUpdateConnections ? device : await devicesService.update({ clientTx, id, data });
        if (connections) {
            await connectionsFacade.update({ clientTx, deviceId: result.id, connections, oldConnections });
        }

        const versions = await dataVersionsFacade.getChanged({ clientTx });
        return { result, versions };
    }

    private async writeDeviceDelete({
        clientTx,
        id,
        persisted
    }: DeviceDeleteWrite<Transaction>): Promise<DeviceMutationResult<DeviceId> | null> {
        const { devicesService, dataVersionsFacade } = this.dependencies;
        const result = await devicesService.delete({ id, clientTx });
        ApiError.handle([
            {
                condition: result === null && persisted,
                message: "El dispositivo no existe",
                apiError: deviceNotFound,
                status: 404
            }
        ]);
        if (!result) {
            return null;
        }

        const versions = await dataVersionsFacade.getChanged({ clientTx });
        return { result, versions };
    }

    private async writeWhitelist({
        clientTx,
        type,
        mac,
        item: { router_id, key }
    }: WhitelistWrite<Transaction>): Promise<DeviceMutationResult<null>> {
        const { whitelistService, dataVersionsFacade } = this.dependencies;
        if (type === whitelistCreate) {
            await whitelistService.create({ clientTx, whitelist: { router_id, connection_mac: mac, key } });
        } else {
            await whitelistService.delete({ clientTx, routerId: router_id, mac });
        }

        const versions = await dataVersionsFacade.getChanged({ clientTx });
        return { result: null, versions };
    }

    private async runDeviceMutation<Result>({
        id,
        execute
    }: DeviceId & { execute: () => Promise<Result> }): Promise<Result> {
        const previous = this.activeMutations.get(id);
        const current = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(async () => {
            const operations = await this.dependencies.deviceOperationsFacade.getAll({
                deviceId: id,
                statuses: ACTIVE_DEVICE_OPERATION_STATUSES
            });
            this.checkMutationAvailability(operations.length > 0 || this.activeRouters.has(id));
            return execute();
        });
        this.activeMutations.set(id, current);
        try {
            return await current;
        } finally {
            if (this.activeMutations.get(id) === current) {
                this.activeMutations.delete(id);
            }
        }
    }

    private planRouterActions({ routers, connections, nameChanged }: DeviceRouterPlan): DeviceRouterAction[] {
        const actions: DeviceRouterAction[] = [];
        for (const { id, connections: allowed } of routers) {
            for (const { ctype, mac, key } of allowed) {
                const target = connections.find(({ ctype: targetType }) => targetType === ctype);
                if (target?.mac === mac && !nameChanged) {
                    continue;
                }

                actions.push({ router_id: id, action: remove, ctype, key });
                if (target) {
                    actions.push({ router_id: id, action: add, ctype, key });
                }
            }
        }
        return actions;
    }

    private resolveRouterItems({ items, routers, connections }: DeviceRouterItems): DeviceRouterItem[] {
        return items.map((item) => {
            const { router_id, ctype, action } = item;
            const router = routers.find(({ id }) => id === router_id);
            const source = action === add ? (connections ?? router?.connections) : router?.connections;
            const connection = source?.find(({ ctype: connectionType }) => connectionType === ctype);
            return { ...item, mac: connection?.mac ?? null };
        });
    }

    private async persistDeviceMutation<Result>({
        operation,
        oldName,
        routers,
        actions: [first, ...remaining],
        onPrepared,
        execute
    }: DeviceMutation<Transaction, Result>): Promise<Result> {
        if (!first) {
            return this.dependencies.tx(execute);
        }

        const { device_id } = operation;
        const actions: [DeviceRouterAction, ...DeviceRouterAction[]] = [first, ...remaining];
        const routerIds = [...new Set(actions.map(({ router_id }) => router_id))];
        return this.withRouterMutation({
            deviceId: device_id,
            routerIds,
            execute: () => this.executePersistedMutation({ operation, oldName, routers, actions, onPrepared, execute })
        });
    }

    private async withRouterMutation<Result>({
        deviceId,
        routerIds,
        execute
    }: RouterMutation<Result>): Promise<Result> {
        this.checkMutationAvailability(
            routerIds.some((id) => this.activeRouters.has(id) || (id !== deviceId && this.activeMutations.has(id)))
        );
        for (const id of routerIds) {
            this.activeRouters.add(id);
        }

        try {
            return await execute();
        } finally {
            for (const id of routerIds) {
                this.activeRouters.delete(id);
            }
        }
    }

    private async executePersistedMutation<Result>({
        operation,
        oldName,
        routers,
        actions,
        automations = new Map<string, RouterAutomation>(),
        onPrepared,
        execute
    }: DeviceMutation<Transaction, Result> & {
        actions: [DeviceRouterAction, ...DeviceRouterAction[]];
        automations?: Map<string, RouterAutomation>;
    }): Promise<Result> {
        const { deviceOperationsFacade, tx } = this.dependencies;
        const { device_id, type, device_data } = operation;
        const newName = device_data?.name ?? oldName;
        const created = await tx((clientTx) => deviceOperationsFacade.create({ clientTx, operation, items: actions }));
        const { id } = created;
        onPrepared?.(id);
        await this.saveOperationStatus({ id, status: inProgress });
        const items = this.resolveRouterItems({
            items: created.items.map(({ id: itemId, position }) => {
                return { id: itemId, operation_id: id, position, status: itemPending, ...actions[position] };
            }),
            routers,
            connections: device_data?.connections
        });
        return this.finishPersistedMutation({
            operation: { id, device_id },
            type,
            oldName,
            newName,
            routers,
            items,
            automations,
            execute,
            apply: async () => {
                for (const item of items) {
                    const action = this.getRouterAction(item);
                    const automation = this.getRouterAutomation({ id: item.router_id, routers, automations });
                    await this.saveItemStatus(item, itemInProgress);
                    await this.executeRouterAction({ ...action, automation, name: newName });
                    await this.saveItemStatus(item, itemCompleted);
                }
            }
        });
    }

    private async finishPersistedMutation<Result>({
        operation,
        type,
        oldName,
        newName,
        routers,
        items,
        automations,
        execute,
        apply
    }: PersistedDeviceMutation<Transaction, Result>): Promise<Result> {
        const { tx } = this.dependencies;
        const { id, device_id } = operation;
        const context = { operation, oldName, newName, routers, items, automations };
        let commit: { result: Result } | undefined;
        try {
            await apply?.();
            return await tx(async (clientTx) => {
                await this.saveOperationStatus({ id, status: completed, clientTx });
                const result = await execute(clientTx);
                commit = { result };
                return result;
            });
        } catch (error) {
            if (commit) {
                const status = await this.verifyDeviceCommit({ id, device_id }, error);
                if (status === completed || (status === null && type === deleteOperation)) {
                    return commit.result;
                }

                if (status === undefined || status === null) {
                    throw error;
                }
            }

            const failure = await this.reconcileRouterActions({ ...context, mode: "restore" });
            if (failure) {
                const { cause, affectedRouters } = failure;
                ApiError.handle([
                    {
                        condition:
                            cause instanceof ApiError &&
                            (cause.code === routerAddFailed ||
                                cause.code === routerDeleteFailed ||
                                cause.code === internalError),
                        message: `No se pudieron restaurar los routers: ${affectedRouters}`,
                        apiError: routerRollbackFailed,
                        cause
                    }
                ]);
                throw cause;
            }

            throw error;
        }
    }

    private checkMutationAvailability(occupied: boolean): void {
        ApiError.handle([
            {
                condition: occupied,
                message: "El dispositivo tiene una operación pendiente",
                status: 409,
                apiError: deviceOperationInProgress
            }
        ]);
    }

    private async verifyDeviceCommit(
        { id, device_id }: DeviceReconciliation["operation"],
        cause: unknown
    ): Promise<DeviceOperationStatus | null | undefined> {
        const { deviceOperationsFacade, tx } = this.dependencies;
        try {
            const status = await tx((clientTx) => deviceOperationsFacade.getStatusForUpdate({ id, clientTx }));
            if (status !== completed) {
                DefaultDevicesFacade.LOGGER.warn({
                    event: databaseOperationFailed,
                    message: "Device transaction returned a commit error",
                    context: `Device: ${device_id}\noperationId: ${id}\nPersisted status: ${status ?? "deleted"}`,
                    error: cause
                });
            }

            return status;
        } catch (error) {
            DefaultDevicesFacade.LOGGER.error({
                event: databaseOperationFailed,
                message: "Could not verify device transaction commit",
                context: `Device: ${device_id}\noperationId: ${id}`,
                error: { cause, verification: error }
            });
            return undefined;
        }
    }

    private async reconcileRouterActions({
        operation: { id, device_id },
        oldName,
        newName,
        routers,
        items,
        automations,
        mode
    }: DeviceReconciliation): Promise<DeviceRollbackFailure | null> {
        const restore = mode === "restore";
        if (restore) {
            await this.saveOperationStatus({ id, status: rollingBack });
        }

        const failedRouters = new Set(
            items.filter(({ status }) => status === itemFailed).map(({ router_id }) => router_id)
        );
        const failures: { context: string; error: unknown }[] = [];
        for (const item of restore ? items.toReversed() : items) {
            const { router_id, ctype, key, status } = item;
            const skip = restore
                ? status === itemPending || status === itemRolledBack || status === itemFailed
                : status === itemCompleted;
            if (skip) {
                continue;
            }

            if (restore) {
                await this.saveItemStatus(item, itemRollingBack);
            }

            let observed: RouterWhitelistEntry | null | undefined;
            try {
                const { action, mac } = this.getRouterAction(item);
                const normalizedMac = mac.replaceAll("-", ":").toUpperCase();
                const automation = this.getRouterAutomation({ id: router_id, routers, automations });
                const shouldExist = restore ? action === remove : action === add;
                const name = restore ? oldName : newName;
                const keepReplacement =
                    oldName !== newName &&
                    items.some((other) => {
                        return (
                            other.router_id === router_id &&
                            other.key === key &&
                            other.action === (action === add ? remove : add) &&
                            other.mac?.replaceAll("-", ":").toUpperCase() === normalizedMac
                        );
                    });
                const entries = await automation.list();
                observed = entries.find(({ mac }) => mac === normalizedMac) ?? null;
                ApiError.handle([
                    {
                        condition: observed !== null && observed.key !== key,
                        message: "La entrada de la lista blanca del router tiene una clave inesperada",
                        apiError: internalError
                    },
                    {
                        condition:
                            shouldExist &&
                            key !== null &&
                            entries.some(({ key: entryKey, mac }) => {
                                return entryKey === key && mac !== normalizedMac;
                            }),
                        message: "La clave de la lista blanca del router pertenece a otra MAC",
                        apiError: internalError
                    }
                ]);

                const matches = shouldExist
                    ? observed?.name === name
                    : !observed || (keepReplacement && observed.name === name);
                if (!matches) {
                    if (!restore && status !== itemInProgress) {
                        await this.saveItemStatus(item, itemInProgress);
                    }

                    if (observed) {
                        await this.executeRouterAction({ automation, action: remove, mac: normalizedMac, key, name });
                    }

                    if (shouldExist) {
                        await this.executeRouterAction({ automation, action: add, mac: normalizedMac, key, name });
                    }
                }
            } catch (error) {
                failedRouters.add(router_id);
                failures.push({
                    context:
                        `Router: ${router_id}\nMAC: ${item.mac}\nKey: ${key}\nAction: ${item.action}\nConnection type: ${ctype}\nItem status: ${status}` +
                        `\nObserved: ${JSON.stringify(observed) ?? "unavailable"}`,
                    error
                });
                if (restore) {
                    await this.saveItemStatus(item, itemFailed);
                }

                if (!restore) {
                    break;
                }

                continue;
            }

            await this.saveItemStatus(item, restore ? itemRolledBack : itemCompleted);
        }

        const affectedRouters = [...failedRouters].join(", ");
        if (failedRouters.size) {
            DefaultDevicesFacade.LOGGER.warn({
                event: restore ? routerRollbackFailedEvent : LOG_EVENT.routerOperationFailed,
                message: "Router whitelist reconciliation failed",
                context: [
                    `Device: ${device_id}`,
                    `operationId: ${id}`,
                    `Previous name: ${oldName}`,
                    `Requested name: ${newName}`,
                    `Affected routers: ${affectedRouters}`,
                    ...failures.map(({ context }) => context)
                ].join("\n"),
                error: { causes: failures.map(({ error }) => error) }
            });
        }

        if (restore) {
            await this.saveOperationStatus({ id, status: failedRouters.size ? failed : rolledBack });
        }

        return failedRouters.size ? { cause: failures[0]?.error, affectedRouters } : null;
    }

    private getRouterAction({
        action,
        mac,
        key
    }: DeviceRouterItem): DeleteAllowParams & Pick<DeviceRouterAction, "action"> {
        ApiError.handle([
            {
                condition: !action || !mac,
                message: "No se encontró la conexión de la acción del router",
                apiError: internalError
            }
        ]);
        return { action: action!, mac: mac!, key };
    }

    private async executeRouterAction({
        automation,
        action,
        mac,
        key,
        name
    }: AddAllowParams & { automation: RouterAutomation; action: DeviceRouterAction["action"] }): Promise<void> {
        if (action === add) {
            await automation.create({ mac, key, name });
            return;
        }

        await automation.delete({ mac, key });
    }

    private getRouterAutomation({ id, routers, automations }: DeviceId & DeviceRouterAutomations): RouterAutomation {
        const existing = automations.get(id);
        if (existing) {
            return existing;
        }

        const router = routers.find(({ id: routerId }) => routerId === id);
        const model = router?.model;
        ApiError.handle([
            {
                condition: !router,
                message: "No se encontró el router de la operación",
                apiError: internalError
            },
            {
                condition: !model,
                message: `${router?.name ?? id} no tiene implementación disponible`,
                status: 400,
                apiError: routerImplementationNotFound
            }
        ]);
        const automation = new this.dependencies.routerAutomation({ router: { ...router!, model: model! } });
        automations.set(id, automation);
        return automation;
    }

    private async saveOperationStatus(params: DeviceOperationStatusUpdate<Transaction>): Promise<void> {
        const result = await this.dependencies.deviceOperationsFacade.updateStatus(params);
        ApiError.handle([
            {
                condition: !result,
                message: "No se encontró la operación del dispositivo",
                apiError: internalError
            }
        ]);
    }

    private async saveItemStatus(item: DeviceOperationItem, status: DeviceOperationItem["status"]): Promise<void> {
        const result = await this.dependencies.deviceOperationsFacade.updateItemStatus({ id: item.id, status });
        ApiError.handle([
            {
                condition: !result,
                message: "No se encontró la acción del router",
                apiError: internalError
            }
        ]);
        item.status = status;
    }

    private async getAllowedRouters({ id }: DeviceId): Promise<RouterAutomationSource[]> {
        const source = await this.dependencies.devicesService.getRoutersByAllowedDevice({ allowedDeviceId: id });
        return this.dependencies.devicesMapper.routersToAutomation(source);
    }

    private async getWhitelistRouter({ id }: DeviceId): Promise<RouterAutomationSource> {
        const router = await this.dependencies.devicesService.getById({ id }).catch((error: unknown) => {
            ApiError.handle([
                {
                    condition: error instanceof ApiError && error.code === deviceNotFound,
                    message: "El router no existe",
                    status: 404,
                    apiError: whitelistRouterNotFound,
                    cause: error
                }
            ]);
            throw error;
        });
        const { name, model, ip, admin_pass, type } = router;
        ApiError.handle([
            {
                condition: type !== DEVICE_TYPE.router || !ip || !admin_pass,
                message: "El router no existe",
                status: 404,
                apiError: whitelistRouterNotFound
            }
        ]);
        return { id, name, model, ip: ip!, admin_pass: admin_pass!, connections: [] };
    }

    private async getWhitelistRecoveryRouter({
        items: [item],
        connections
    }: Pick<DeviceRouterItems, "items" | "connections">): Promise<RouterAutomationSource> {
        const connection = connections?.find(({ ctype }) => ctype === item?.ctype);
        ApiError.handle([
            {
                condition: !item || !connection,
                message: "La operación de lista blanca no contiene la conexión del dispositivo",
                apiError: internalError
            }
        ]);
        const { router_id, key } = item!;
        const router = await this.getWhitelistRouter({ id: router_id });
        router.connections.push({ ...connection!, key });
        return router;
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
