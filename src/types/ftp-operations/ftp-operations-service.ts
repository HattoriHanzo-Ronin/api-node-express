import type { FtpOperation } from "./ftp-operations-model.js";

export type FtpQueuePersistenceParams<Result> = Pick<FtpOperation, "type"> & {
    userId: FtpOperation["user_id"];
    persist: () => Promise<Result>;
};
