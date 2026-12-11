import type DeviceOperationsFacade from "../device-operations-facade.js";
import type { DeviceOperationsFacadeDependencies } from "../../types/device-operations/default-device-operations-facade.js";
import type { DeviceOperationCreate } from "../../types/device-operations/device-operations-facade.js";
import type { DeviceOperationItemStatusUpdate } from "../../types/device-operations/device-operation-items-model.js";
import type {
    DeviceOperationRead,
    DeviceOperationsFilter,
    DeviceOperationStatusRead,
    DeviceOperationStatusUpdate
} from "../../types/device-operations/device-operations-model.js";

/**
 * Default device operations facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDeviceOperationsFacade<Transaction> implements DeviceOperationsFacade<Transaction> {
    constructor(private readonly dependencies: DeviceOperationsFacadeDependencies<Transaction>) {}

    async getById({ id, clientTx }: DeviceOperationRead<Transaction>) {
        const { deviceOperationsService, deviceOperationItemsService, deviceOperationsMapper } = this.dependencies;
        const operation = await deviceOperationsService.getById({ id, clientTx });
        if (!operation) {
            return null;
        }

        const items = await deviceOperationItemsService.getByOperations({ operationIds: [id], clientTx });
        return deviceOperationsMapper.toDomain({ operation, items });
    }

    async getAll(params: DeviceOperationsFilter) {
        const { deviceOperationsService, deviceOperationItemsService, deviceOperationsMapper } = this.dependencies;
        const operations = await deviceOperationsService.getAll(params);
        if (operations.length === 0) {
            return [];
        }

        const operationIds = operations.map(({ id }) => id);
        const items = await deviceOperationItemsService.getByOperations({ operationIds });
        const itemsByOperation = Map.groupBy(items, ({ operation_id }) => operation_id);
        return operations.map((operation) => {
            return deviceOperationsMapper.toDomain({ operation, items: itemsByOperation.get(operation.id) ?? [] });
        });
    }

    async create({ clientTx, operation, items }: DeviceOperationCreate<Transaction>) {
        const { deviceOperationsService, deviceOperationItemsService, deviceOperationsMapper } = this.dependencies;
        const { id } = await deviceOperationsService.insert({
            clientTx,
            operation: deviceOperationsMapper.toOperationPersistence(operation)
        });
        const insertedItems = await deviceOperationItemsService.insertMany({
            clientTx,
            items: deviceOperationsMapper.toPersistence({ operationId: id, items })
        });
        return { id, items: insertedItems };
    }

    async getStatusForUpdate(params: DeviceOperationStatusRead<Transaction>) {
        return this.dependencies.deviceOperationsService.getStatusForUpdate(params);
    }

    async updateStatus(params: DeviceOperationStatusUpdate<Transaction>) {
        return this.dependencies.deviceOperationsService.updateStatus(params);
    }

    async updateItemStatus(params: DeviceOperationItemStatusUpdate<Transaction>) {
        return this.dependencies.deviceOperationItemsService.updateStatus(params);
    }
}
