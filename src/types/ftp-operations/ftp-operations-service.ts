import type { FtpOperation, FtpPersistableOperationType } from "./ftp-operations-model.js";

export type FtpQueuePersistenceParams<Result> = {
    type: FtpPersistableOperationType;
    userId: FtpOperation["user_id"];
    persist: () => Promise<Result>;
};
