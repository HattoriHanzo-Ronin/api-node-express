import type { DEVICE_OPERATION_ITEM_ACTION, DEVICE_OPERATION_ITEM_STATUS } from "../../config/constants.js";
import type { Connection } from "../connections/connections-model.js";
import type { Whitelist } from "../whitelist/whitelist-model.js";

export type DeviceOperationItemAction =
    (typeof DEVICE_OPERATION_ITEM_ACTION)[keyof typeof DEVICE_OPERATION_ITEM_ACTION];

export type DeviceOperationItemStatus =
    (typeof DEVICE_OPERATION_ITEM_STATUS)[keyof typeof DEVICE_OPERATION_ITEM_STATUS];

export type DeviceOperationItem = {
    id: string;
    operation_id: string;
    router_id: string;
    action: DeviceOperationItemAction | null;
    ctype: Connection["ctype"];
    key: Whitelist["key"];
    position: number;
    status: DeviceOperationItemStatus;
};

export type DeviceOperationItemId = Pick<DeviceOperationItem, "id">;

export type DeviceOperationInsertedItem = Pick<DeviceOperationItem, "id" | "position">;

export type DeviceOperationItemsByOperations<Transaction> = {
    operationIds: DeviceOperationItem["operation_id"][];
    clientTx?: Transaction;
};

export type DeviceOperationItemWrite = Omit<DeviceOperationItem, "id" | "status">;

export type DeviceOperationItemsWrite = [DeviceOperationItemWrite, ...DeviceOperationItemWrite[]];

export type DeviceOperationItemsInsert<Transaction> = {
    clientTx: Transaction;
    items: DeviceOperationItemsWrite;
};

export type DeviceOperationItemStatusUpdate<Transaction> = DeviceOperationItemId &
    Pick<DeviceOperationItem, "status"> & { clientTx?: Transaction };
