import type DeviceOperationsService from "../device-operations-service.js";
import type { DeviceOperationsServiceDependencies } from "../../types/device-operations/default-device-operations-service.js";
import type {
    DeviceOperationRead,
    DeviceOperationInsert,
    DeviceOperationStatusRead,
    DeviceOperationStatusUpdate,
    DeviceOperationsFilter
} from "../../types/device-operations/device-operations-model.js";

/**
 * Default device operations service
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDeviceOperationsService<Transaction> implements DeviceOperationsService<Transaction> {
    constructor(private readonly dependencies: DeviceOperationsServiceDependencies<Transaction>) {}

    async getById(params: DeviceOperationRead<Transaction>) {
        return this.dependencies.deviceOperationsModel.getById(params);
    }

    async getAll(params: DeviceOperationsFilter) {
        return this.dependencies.deviceOperationsModel.getAll(params);
    }

    async insert(params: DeviceOperationInsert<Transaction>) {
        try {
            return await this.dependencies.deviceOperationsModel.insert(params);
        } catch (err) {
            this.dependencies.entityError(err);
            throw err;
        }
    }

    async getStatusForUpdate(params: DeviceOperationStatusRead<Transaction>) {
        return this.dependencies.deviceOperationsModel.getStatusForUpdate(params);
    }

    async updateStatus(params: DeviceOperationStatusUpdate<Transaction>) {
        try {
            return await this.dependencies.deviceOperationsModel.updateStatus(params);
        } catch (err) {
            this.dependencies.entityError(err);
            throw err;
        }
    }
}
