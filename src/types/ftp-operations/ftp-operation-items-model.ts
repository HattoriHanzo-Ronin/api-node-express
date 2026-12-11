import type { FTP_OPERATION_ITEM_STATUS } from "../../config/constants.js";

export type FtpOperationItemStatus = (typeof FTP_OPERATION_ITEM_STATUS)[keyof typeof FTP_OPERATION_ITEM_STATUS];

export type FtpOperationItem = {
    id: string;
    operation_id: string;
    source_path: string | null;
    destination_path: string | null;
    status: FtpOperationItemStatus;
};

export type FtpOperationItemId = Pick<FtpOperationItem, "id">;

export type FtpOperationInsertedItem = Pick<FtpOperationItem, "id" | "source_path" | "destination_path">;

export type FtpOperationItemsByOperation = Pick<FtpOperationItem, "operation_id">;

export type FtpOperationItemsByOperations = { operationIds: FtpOperationItem["operation_id"][] };

export type FtpOperationItemsReset<Transaction> = FtpOperationItemsByOperation & { clientTx: Transaction };

export type FtpOperationItemsTransfer<Transaction> = {
    clientTx: Transaction;
    sourceId: FtpOperationItem["operation_id"];
    destinationId: FtpOperationItem["operation_id"];
    itemIds: FtpOperationItem["id"][];
};

export type FtpOperationItemInsert<Transaction> = {
    clientTx: Transaction;
    items: Omit<FtpOperationItem, "id" | "status">[];
};

export type FtpOperationItemStatusUpdate<Transaction> = FtpOperationItemId &
    Pick<FtpOperationItem, "status"> & { clientTx?: Transaction };

export type FtpOperationItemDestinationUpdate<Transaction> = FtpOperationItemId &
    Pick<FtpOperationItem, "destination_path"> &
    Partial<Pick<FtpOperationItem, "status">> & { clientTx?: Transaction };
