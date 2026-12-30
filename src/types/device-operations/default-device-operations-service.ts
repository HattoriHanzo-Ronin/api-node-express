import type DeviceOperationsModel from "../../models/device-operations-model.js";

export type DeviceOperationsServiceDependencies<Transaction> = {
    deviceOperationsModel: DeviceOperationsModel<Transaction>;
    entityError: (error: unknown) => void;
};
