import type DevicesModel from "../../models/devices-model.js";

export type DevicesServiceDependencies<Transaction> = {
    devicesModel: DevicesModel<Transaction>;
    entityError: (error: unknown) => void;
};
