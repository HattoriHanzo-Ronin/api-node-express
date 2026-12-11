import type { OPERATION_VERSION } from "../../config/constants.js";
import type { Connection } from "../connections/connections-model.js";
import type { DeviceOperationItem } from "../device-operations/device-operation-items-model.js";
import type { DeviceOperation, DeviceOperationsFilter } from "../device-operations/device-operations-model.js";
import type { FtpOperationsFilter } from "../ftp-operations/ftp-operations-model.js";
import type { OperationPagination } from "./operations-pagination.js";

export type OperationVersionId = (typeof OPERATION_VERSION)[keyof typeof OPERATION_VERSION];

export type DeviceOperationsQuery = Pick<DeviceOperationsFilter, "deviceId" | "routerId" | "type"> &
    Partial<Pick<DeviceOperation, "status">> &
    OperationPagination;

export type FtpOperationsQuery = Pick<FtpOperationsFilter, "parentId" | "userId" | "type"> & {
    status?: NonNullable<FtpOperationsFilter["statuses"]>[number];
} & OperationPagination;

export type DeviceHistoryItem = Omit<DeviceOperationItem, "operation_id"> & {
    old_mac?: Connection["mac"];
    new_mac?: Connection["mac"];
};

export type DeviceHistoryOperation = Omit<DeviceOperation, "device_data"> & { items: DeviceHistoryItem[] };
