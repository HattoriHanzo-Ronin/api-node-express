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
    private readonly deviceOperationsModel: DeviceOperationsServiceDependencies<Transaction>["deviceOperationsModel"];

    constructor({ deviceOperationsModel }: DeviceOperationsServiceDependencies<Transaction>) {
        this.deviceOperationsModel = deviceOperationsModel;
    }

    async getById(params: DeviceOperationRead<Transaction>) {
        return this.deviceOperationsModel.getById(params);
    }

    async getAll(params: DeviceOperationsFilter) {
        return this.deviceOperationsModel.getAll(params);
    }

    async insert(params: DeviceOperationInsert<Transaction>) {
        return this.deviceOperationsModel.insert(params);
    }

    async getStatusForUpdate(params: DeviceOperationStatusRead<Transaction>) {
        return this.deviceOperationsModel.getStatusForUpdate(params);
    }

    async updateStatus(params: DeviceOperationStatusUpdate<Transaction>) {
        return this.deviceOperationsModel.updateStatus(params);
    }
}
