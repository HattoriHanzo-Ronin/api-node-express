import type { FtpOperationInsert } from "./ftp-operations-model.js";
import type { FtpOperationDetails } from "./ftp-operations-mapper.js";
import type { FtpOperationItem, FtpOperationInsertedItem } from "./ftp-operation-items-model.js";

export type FtpOperationCreate<Transaction> = {
    clientTx: Transaction;
    operation: Omit<FtpOperationInsert<Transaction>["operation"], "parent_id"> & {
        parent_id?: FtpOperationDetails["parent_id"];
    };
    items?: [
        Pick<FtpOperationItem, "source_path" | "destination_path">,
        ...Pick<FtpOperationItem, "source_path" | "destination_path">[]
    ];
};

export type FtpOperationCreated = Pick<FtpOperationDetails, "id" | "parent_id"> & { items: FtpOperationInsertedItem[] };

export type FtpMoveDeleteTransition<Transaction> = {
    clientTx: Transaction;
    parentId: FtpOperationDetails["id"];
    copyId: FtpOperationDetails["id"];
    userId: FtpOperationDetails["user_id"];
};

export type FtpMoveSplit<Transaction> = {
    clientTx: Transaction;
    sourceId: FtpOperationDetails["id"];
    userId: FtpOperationDetails["user_id"];
    itemIds: FtpOperationItem["id"][];
};
