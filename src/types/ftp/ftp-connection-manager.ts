import type { VerifiedAccessToken } from "../auth/auth-facade.js";
import type { UserId } from "../users/users-model.js";

export type FtpSessionUser = VerifiedAccessToken | UserId;

export type FtpPoolType = "watcher" | "interactive" | "thumbnail" | "transfer";

export type Release = () => void;

export type FtpLockRequest = {
    paths: string[];
    sharedPaths: string[];
    treePaths: string[];
    sharedTreePaths: string[];
};

export type ExecuteFtpOperationParams<Client, Result> = {
    authUser: FtpSessionUser;
    operationId?: string;
    pool: FtpPoolType;
    paths?: string[];
    sharedPaths?: string[];
    treePaths?: string[];
    skipLocked?: boolean;
    readOnly?: boolean;
    transfer?: boolean;
    onConnectionFailure?: () => void;
    callback: (params: { client: Client }) => Promise<Result>;
};

export type ExecuteRequiredFtpOperationParams<Client, Result> = ExecuteFtpOperationParams<Client, Result> & {
    pool: Exclude<FtpPoolType, "watcher">;
    skipLocked?: false;
};

export type FtpLockTransferParams = {
    authUser: FtpSessionUser;
    operationId?: string;
    paths: string[];
    sharedPaths: string[];
    treePaths: string[];
    sharedTreePaths?: string[];
    onConnectionFailure?: () => void;
};

export type FtpLockReservationParams = Pick<FtpLockTransferParams, "authUser" | "paths" | "treePaths"> & {
    operationId: string;
};

export type FtpLockReservationId = Pick<FtpLockReservationParams, "authUser" | "operationId">;

export type FtpHeldReservation = FtpLockReservationParams & { release: Release; sharedPaths?: string[] };
