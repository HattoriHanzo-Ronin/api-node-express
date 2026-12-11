import type DeviceOperationItemsService from "../device-operation-items-service.js";
import type { DeviceOperationItemsServiceDependencies } from "../../types/device-operations/default-device-operation-items-service.js";
import type {
    DeviceOperationItemsByOperations,
    DeviceOperationItemsInsert,
    DeviceOperationItemStatusUpdate
} from "../../types/device-operations/device-operation-items-model.js";

/**
 * Default device operation items service
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDeviceOperationItemsService<
    Transaction
> implements DeviceOperationItemsService<Transaction> {
    private readonly deviceOperationItemsModel: DeviceOperationItemsServiceDependencies<Transaction>["deviceOperationItemsModel"];

    constructor({ deviceOperationItemsModel }: DeviceOperationItemsServiceDependencies<Transaction>) {
        this.deviceOperationItemsModel = deviceOperationItemsModel;
    }

    async getByOperations(params: DeviceOperationItemsByOperations<Transaction>) {
        return this.deviceOperationItemsModel.getByOperations(params);
    }

    async insertMany(params: DeviceOperationItemsInsert<Transaction>) {
        return this.deviceOperationItemsModel.insertMany(params);
    }

    async updateStatus(params: DeviceOperationItemStatusUpdate<Transaction>) {
        return this.deviceOperationItemsModel.updateStatus(params);
    }
}
