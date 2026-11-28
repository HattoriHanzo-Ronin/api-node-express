import type { FtpOperation } from "./ftp-operations-model.js";
import type { FtpOperationItem } from "./ftp-operation-items-model.js";

export type FtpOperationDetails = FtpOperation & { items: FtpOperationItem[] };

export type FtpOperationMapping = { operation: FtpOperation; items: FtpOperationItem[] };

export type FtpOperationItemsMapping = {
    operationId: string;
    items: Pick<FtpOperationItem, "source_path" | "destination_path">[];
};
