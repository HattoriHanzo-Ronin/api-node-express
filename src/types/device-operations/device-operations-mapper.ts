import type { UpdateDevice } from "../devices/devices-facade.js";
import type { DeviceOperation, DeviceOperationWrite } from "./device-operations-model.js";
import type { DeviceOperationItem, DeviceOperationItemWrite } from "./device-operation-items-model.js";

export type DeviceOperationData = Omit<UpdateDevice, "id">;

export type DeviceOperationInput = Omit<DeviceOperationWrite, "device_data"> & {
    device_data?: DeviceOperationData;
};

export type DeviceOperationDetails = Omit<DeviceOperation, "device_data"> & {
    device_data: DeviceOperationData | null;
    items: DeviceOperationItem[];
};

export type DeviceOperationMapping = { operation: DeviceOperation; items: DeviceOperationItem[] };

export type DeviceOperationItemInput = Pick<DeviceOperationItemWrite, "router_id" | "ctype"> &
    Partial<Pick<DeviceOperationItemWrite, "action" | "key">>;

export type DeviceOperationItemsMapping = {
    operationId: DeviceOperationItem["operation_id"];
    items: [DeviceOperationItemInput, ...DeviceOperationItemInput[]];
};
