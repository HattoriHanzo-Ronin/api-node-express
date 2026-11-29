import type { ApiErrorCode, ApiErrorOptions } from "../utils/api-error.js";

export type SftpDisconnectionErrorParams = Pick<ApiErrorOptions, "cause"> & {
    interruptionCode?: Extract<ApiErrorCode, `FTP_${string}_INTERRUPTED`>;
};
