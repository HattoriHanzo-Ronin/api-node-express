import type { OperationPagination } from "../operations/operations-pagination.js";
import type { DEVICE_OPERATION_STATUS, DEVICE_OPERATION_TYPE } from "../../config/constants.js";

export type DeviceOperationType = (typeof DEVICE_OPERATION_TYPE)[keyof typeof DEVICE_OPERATION_TYPE];

export type DeviceOperationStatus = (typeof DEVICE_OPERATION_STATUS)[keyof typeof DEVICE_OPERATION_STATUS];

export type DeviceOperation = {
    id: string;
    device_id: string;
    type: DeviceOperationType;
    device_data: string | null;
    status: DeviceOperationStatus;
    created_at: Date;
};

export type DeviceOperationId = Pick<DeviceOperation, "id">;

export type DeviceOperationWrite = Pick<DeviceOperation, "device_id" | "type" | "device_data">;

export type DeviceOperationInsert<Transaction> = {
    clientTx: Transaction;
    operation: DeviceOperationWrite;
};

export type DeviceOperationRead<Transaction> = DeviceOperationId & { clientTx?: Transaction };

export type DeviceOperationStatusRead<Transaction> = DeviceOperationId & { clientTx: Transaction };

export type DeviceOperationStatusUpdate<Transaction> = DeviceOperationId &
    Pick<DeviceOperation, "status"> & { clientTx?: Transaction };

export type DeviceOperationsFilter = {
    deviceId?: DeviceOperation["device_id"];
    statuses?: readonly DeviceOperationStatus[];
    type?: DeviceOperationType;
    routerId?: string;
    failedItemsOnly?: boolean;
    pagination?: OperationPagination;
};
