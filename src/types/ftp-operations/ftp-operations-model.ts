import type { OperationPagination } from "../operations/operations-pagination.js";
import type { FTP_OPERATION_TYPE, FTP_OPERATION_STATUS } from "../../config/constants.js";

export type FtpOperationType = (typeof FTP_OPERATION_TYPE)[keyof typeof FTP_OPERATION_TYPE];

export type FtpPersistableOperationType = Exclude<FtpOperationType, (typeof FTP_OPERATION_TYPE)["list"]>;

export type FtpOperationStatus = (typeof FTP_OPERATION_STATUS)[keyof typeof FTP_OPERATION_STATUS];

export type FtpOperation = {
    id: string;
    parent_id: string | null;
    user_id: string;
    type: FtpOperationType;
    status: FtpOperationStatus;
    queue_position: number | null;
    created_at: Date;
};

export type FtpOperationId = Pick<FtpOperation, "id">;

export type FtpOperationInsert<Transaction> = {
    clientTx: Transaction;
    operation: Pick<FtpOperation, "parent_id" | "user_id"> & { type: FtpPersistableOperationType; queued?: boolean };
};

export type FtpOperationStatusUpdate = FtpOperationId & Pick<FtpOperation, "status">;

export type FtpOperationStatusUpdateTransaction<Transaction> = FtpOperationStatusUpdate & { clientTx: Transaction };

export type FtpOperationStatusesUpdate = Pick<FtpOperationStatusUpdate, "status"> & { ids: FtpOperation["id"][] };

export type FtpOperationsFilter = {
    statuses?: FtpOperationStatus[];
    type?: FtpPersistableOperationType;
    pagination?: OperationPagination;
    parentId?: string;
    userId?: string;
    orderBy?: "created_at" | "queue_position";
};

export type FtpQueueLock<Transaction> = { clientTx: Transaction; userId: FtpOperation["user_id"] };
