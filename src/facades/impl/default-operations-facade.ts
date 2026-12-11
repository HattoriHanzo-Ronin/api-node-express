import type OperationsFacade from "../operations-facade.js";
import type { ResolveDeviceOperationItem } from "../../types/device-operations/device-operations-facade.js";
import type { OperationsFacadeDependencies } from "../../types/operations/default-operations-facade.js";
import type {
    DeviceHistoryOperation,
    DeviceOperationsQuery,
    FtpOperationsQuery,
    OperationVersionId
} from "../../types/operations/operations-facade.js";
import type { OperationPagination, OperationsPage } from "../../types/operations/operations-pagination.js";
import {
    DEVICE_OPERATION_ITEM_STATUS,
    DEVICE_OPERATION_STATUS,
    DEVICE_OPERATION_TYPE,
    OPERATION_VERSION
} from "../../config/constants.js";
import ApiError from "../../utils/error/api-error.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";

const { failed, rolledBack } = DEVICE_OPERATION_STATUS;
const { failed: itemFailed, rolledBack: itemRolledBack } = DEVICE_OPERATION_ITEM_STATUS;
const { update, whitelistCreate, whitelistDelete } = DEVICE_OPERATION_TYPE;
const { deviceOperations, failedDeviceOperations, ftpOperations } = OPERATION_VERSION;

/**
 * Default operations facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultOperationsFacade<Transaction> implements OperationsFacade {
    private static readonly LOGGER = Logger.getLogger(DefaultOperationsFacade);
    private static readonly VERSION_CHECK_INTERVAL = 5_000;
    private readonly versions: Partial<Record<OperationVersionId, string>> = {};
    private versionTimer?: ReturnType<typeof setTimeout>;
    private watching = false;
    private versionCheckFailed = false;

    constructor(private readonly dependencies: OperationsFacadeDependencies<Transaction>) {}

    async getDevices(params: DeviceOperationsQuery) {
        const version = await this.getVersion({ id: deviceOperations });
        const page = await this.getDevicePage(params);
        return { version, page };
    }

    async getFailedDevices(params: Omit<DeviceOperationsQuery, "status">) {
        const version = await this.getVersion({ id: failedDeviceOperations });
        const page = await this.getDevicePage({ ...params, status: failed, failedItemsOnly: true });
        return { version, page };
    }

    async getFtp({ status, page, pageSize, ...filters }: FtpOperationsQuery) {
        const version = await this.getVersion({ id: ftpOperations });
        const pagination = { page, pageSize };
        const operations = await this.dependencies.ftpOperationsFacade.getAll({
            ...filters,
            statuses: status ? [status] : undefined,
            pagination
        });
        return { version, page: DefaultOperationsFacade.toPage({ operations, pagination }) };
    }

    startWatching() {
        if (this.watching) {
            return;
        }

        this.watching = true;
        this.scheduleVersionCheck();
    }

    stopWatching() {
        this.watching = false;
        clearTimeout(this.versionTimer);
    }

    private async getVersion({ id }: { id: OperationVersionId }): Promise<string> {
        const { version } = await this.dependencies.dataVersionsFacade.getById({ id });
        this.versions[id] ??= version;
        return version;
    }

    private scheduleVersionCheck(): void {
        if (this.watching) {
            this.versionTimer = setTimeout(
                () => this.checkVersions(),
                DefaultOperationsFacade.VERSION_CHECK_INTERVAL
            ).unref();
        }
    }

    private async checkVersions(): Promise<void> {
        const { dataVersionsFacade, socketSessionsFacade } = this.dependencies;
        const ids = Object.values(OPERATION_VERSION);
        try {
            const versions = await dataVersionsFacade.getById({ id: ids });
            if (!this.watching) {
                return;
            }

            this.versionCheckFailed = false;
            for (const id of ids) {
                const version = versions[id];
                const previous = this.versions[id];
                if (version === undefined || (previous !== undefined && BigInt(version) <= BigInt(previous))) {
                    continue;
                }

                this.versions[id] = version;
                if (previous !== undefined) {
                    socketSessionsFacade.notify({ entity: id, data: { version } });
                }
            }
        } catch (error) {
            if (this.watching && !this.versionCheckFailed) {
                this.versionCheckFailed = true;
                DefaultOperationsFacade.LOGGER.warn({
                    event: LOG_EVENT.backgroundFailed,
                    message: "Failed to check operation history versions",
                    error
                });
            }
        } finally {
            this.scheduleVersionCheck();
        }
    }

    async resolveOperationItem({ id, itemId, resolved }: ResolveDeviceOperationItem) {
        if (!resolved) {
            return;
        }

        const { deviceOperationsFacade, tx } = this.dependencies;
        await tx(async (clientTx) => {
            const status = await deviceOperationsFacade.getStatusForUpdate({ id, clientTx });
            const operation =
                status === failed || status === rolledBack
                    ? await deviceOperationsFacade.getById({ id, clientTx })
                    : null;
            const item = operation?.items.find(({ id }) => id === itemId);
            ApiError.handle([
                {
                    condition: !item || (item.status !== itemFailed && item.status !== itemRolledBack),
                    message: "No se encontró la acción fallida del router",
                    status: 404,
                    apiError: API_ERROR.deviceOperationItemNotFound
                }
            ]);
            if (item!.status === itemRolledBack) {
                return;
            }

            await deviceOperationsFacade.updateItemStatus({ id: itemId, status: itemRolledBack, clientTx });
            if (!operation!.items.some(({ id, status }) => id !== itemId && status === itemFailed)) {
                await deviceOperationsFacade.updateStatus({ id, status: rolledBack, clientTx });
            }
        });
    }

    private async getDevicePage({
        status,
        page,
        pageSize,
        routerId,
        failedItemsOnly,
        ...filters
    }: DeviceOperationsQuery & { failedItemsOnly?: boolean }): Promise<OperationsPage<DeviceHistoryOperation>> {
        const { deviceOperationsFacade, connectionsFacade } = this.dependencies;
        const pagination = { page, pageSize };
        const operations = await deviceOperationsFacade.getAll({
            ...filters,
            routerId,
            statuses: status ? [status] : undefined,
            failedItemsOnly,
            pagination
        });
        const result = DefaultOperationsFacade.toPage({ operations, pagination });
        const failedOperations = result.data.filter(({ status }) => status === failed);
        const devicesId = [...new Set(failedOperations.map(({ device_id }) => device_id))];
        const connectionsByDevice = devicesId.length ? await connectionsFacade.getByDevices({ devicesId }) : undefined;
        const data = result.data.map(({ device_data, items, ...operation }) => {
            const currentConnections =
                operation.status === failed ? connectionsByDevice?.get(operation.device_id) : undefined;
            const { type } = operation;
            const recordedConnections = device_data?.connections;
            const priorConnections =
                type === whitelistDelete ? (recordedConnections ?? currentConnections) : currentConnections;
            const requestedConnections = recordedConnections ?? (type === update ? currentConnections : undefined);
            const matchingItems = failedItemsOnly
                ? items.filter(
                      ({ status, router_id }) => status === itemFailed && (!routerId || router_id === routerId)
                  )
                : items;
            return {
                ...operation,
                items: matchingItems.map(({ id, router_id, ctype, action, key, position, status }) => {
                    const oldMac = priorConnections?.find(({ ctype: connectionType }) => connectionType === ctype)?.mac;
                    const newMac = requestedConnections?.find(
                        ({ ctype: connectionType }) => connectionType === ctype
                    )?.mac;
                    return {
                        id,
                        router_id,
                        ctype,
                        action,
                        key,
                        position,
                        status,
                        ...(type !== whitelistCreate && oldMac && { old_mac: oldMac }),
                        ...(type !== whitelistDelete && newMac && { new_mac: newMac })
                    };
                })
            };
        });
        return { ...result, data: failedItemsOnly ? data.filter(({ items }) => items.length > 0) : data };
    }

    private static toPage<Operation>({
        operations,
        pagination
    }: {
        operations: Operation[];
        pagination: OperationPagination;
    }): OperationsPage<Operation> {
        return {
            ...pagination,
            data: operations.slice(0, pagination.pageSize),
            hasMore: operations.length > pagination.pageSize
        };
    }
}
