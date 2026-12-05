import type DeviceOperationItemsModel from "../../models/device-operation-items-model.js";

export type DeviceOperationItemsServiceDependencies<Transaction> = {
    deviceOperationItemsModel: DeviceOperationItemsModel<Transaction>;
};
