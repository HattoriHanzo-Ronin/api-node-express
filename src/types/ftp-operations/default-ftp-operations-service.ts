import type FtpOperationsModel from "../../models/ftp-operations-model.js";

export type FtpOperationsServiceDependencies<Transaction> = { ftpOperationsModel: FtpOperationsModel<Transaction> };
