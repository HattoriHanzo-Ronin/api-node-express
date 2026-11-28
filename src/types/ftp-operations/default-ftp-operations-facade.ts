import type FtpOperationsService from "../../services/ftp-operations-service.js";
import type FtpOperationItemsService from "../../services/ftp-operation-items-service.js";
import type FtpOperationsMapper from "../../mappers/ftp-operations-mapper.js";

export type FtpOperationsFacadeDependencies<Transaction> = {
    ftpOperationsService: FtpOperationsService<Transaction>;
    ftpOperationItemsService: FtpOperationItemsService<Transaction>;
    ftpOperationsMapper: FtpOperationsMapper;
};
