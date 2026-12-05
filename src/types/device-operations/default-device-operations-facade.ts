import type DeviceOperationsService from "../../services/device-operations-service.js";
import type DeviceOperationItemsService from "../../services/device-operation-items-service.js";
import type DeviceOperationsMapper from "../../mappers/device-operations-mapper.js";

export type DeviceOperationsFacadeDependencies<Transaction> = {
    deviceOperationsService: DeviceOperationsService<Transaction>;
    deviceOperationItemsService: DeviceOperationItemsService<Transaction>;
    deviceOperationsMapper: DeviceOperationsMapper;
};
