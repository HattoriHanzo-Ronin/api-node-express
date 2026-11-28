import type FtpOperationItemsModel from "../../models/ftp-operation-items-model.js";

export type FtpOperationItemsServiceDependencies<Transaction> = {
    ftpOperationItemsModel: FtpOperationItemsModel<Transaction>;
};
