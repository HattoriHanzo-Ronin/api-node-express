import type { DeviceOperationId } from "./device-operations-model.js";
import type { DeviceOperationInsertedItem, DeviceOperationItem } from "./device-operation-items-model.js";
import type { DeviceOperationInput, DeviceOperationItemsMapping } from "./device-operations-mapper.js";

export type DeviceOperationCreate<Transaction> = {
    clientTx: Transaction;
    operation: DeviceOperationInput;
    items: DeviceOperationItemsMapping["items"];
};

export type DeviceOperationCreated = DeviceOperationId & { items: DeviceOperationInsertedItem[] };

export type ResolveDeviceOperationItem = DeviceOperationId & { itemId: DeviceOperationItem["id"]; resolved: boolean };
