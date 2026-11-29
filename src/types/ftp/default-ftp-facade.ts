import type { WebSocket } from "ws";
import type Cache from "../../utils/cache/cache.js";
import type FtpService from "../../services/ftp-service.js";
import type FtpMapper from "../../mappers/ftp-mapper.js";
import type SocketSessionsFacade from "../../facades/socket-sessions-facade.js";
import type { MemoryCacheMap } from "../utils/memory-cache.js";
import type { DirectoryHash } from "../utils/directory-cache.js";
import type { FtpEntrySource } from "./ftp-mapper.js";
import type { FtpSessionUser } from "./ftp-connection-manager.js";
import type { ServerResponse } from "node:http";
import type { FtpDownloadStream, FtpSourceEntry } from "./default-ftp-service.js";
import type { UploadedFile } from "../middlewares/middlewares.js";
import type FtpOperationsFacade from "../../facades/ftp-operations-facade.js";
import type { FtpFacadeTransferParams } from "./ftp-facade.js";
import type { FtpOperationDetails } from "../ftp-operations/ftp-operations-mapper.js";
import type { FtpOperationItem, FtpOperationItemStatus } from "../ftp-operations/ftp-operation-items-model.js";
import type { FtpOperationCreated } from "../ftp-operations/ftp-operations-facade.js";
import type {
    FtpCopyFailure,
    FtpCopyParams,
    FtpDeleteParams,
    FtpDirectoryListParams,
    FtpDirectoryParams,
    FtpMoveExecutionParams,
    FtpRestoreMoveParams
} from "./ftp-service.js";

export type FtpFacadeDependencies<Transaction = unknown> = {
    ftpService: FtpService<ServerResponse, FtpDownloadStream, UploadedFile, Buffer, FtpSourceEntry>;
    ftpMapper: FtpMapper<FtpSourceEntry>;
    memoryCache: Cache<MemoryCacheMap>;
    directoryCache: Cache<DirectoryHash>;
    socketSessionsFacade: SocketSessionsFacade<WebSocket>;
    ftpOperationsFacade: FtpOperationsFacade<Transaction>;
    tx: <Result>(callback: (clientTx: Transaction) => Result | Promise<Result>) => Promise<Result>;
};

export type FtpThumbnailSyncParams = { dir: string; entries: FtpEntrySource[]; authUser: FtpSessionUser };

export type FtpThumbnailQueueParams = FtpDirectoryParams & { names: string[] };

export type FtpThumbnailJob = { retryOnFailure: boolean };

export type FtpThumbnailFetchParams = FtpDirectoryParams & { jobKey: string; jobs: Map<string, FtpThumbnailJob> };

export type FtpThumbnailJobParams = Pick<FtpThumbnailFetchParams, "jobKey"> & { name: string; job: FtpThumbnailJob };

export type FtpThumbnailRetryParams = Pick<FtpDirectoryParams, "authUser"> & Pick<FtpOperationCreated, "items">;

export type FtpWatchDirectoryParams = { dir: string; authUser: FtpSessionUser } & (
    { entries: FtpEntrySource[]; hash?: string } | { entries?: FtpEntrySource[]; hash: string }
);

export type FtpNotificationParams = { authUser: FtpSessionUser; dir: string; version: string };

export type FtpRollbackUploadParams = FtpFacadeTransferParams & { cancelled: boolean };

export type FtpRecoverOperationParams = { operation: FtpOperationDetails; authUser: FtpSessionUser };

export type FtpCopyCleanupParams = Pick<FtpOperationDetails, "id" | "items"> &
    Pick<FtpRecoverOperationParams, "authUser">;

export type FtpCopyTrackingParams = Pick<FtpOperationCreated, "id" | "items"> &
    Pick<FtpRecoverOperationParams, "authUser"> & { recovering?: boolean };

export type FtpCopyTrackingCallbacks = Required<Pick<FtpCopyParams, "onStart" | "onApplied" | "onFailure">>;

export type FtpCopyFailureContext = Pick<FtpCopyFailure, "error" | "connectionLost"> & { ownerId: string; id?: string };

export type FtpMoveOperation = Pick<FtpOperationDetails, "id" | "items">;

export type FtpMoveExecution = Pick<
    FtpMoveExecutionParams,
    "dir" | "entries" | "destination" | "authUser" | "onEntry" | "onComplete"
> & {
    operation?: FtpMoveOperation;
};

export type FtpCompoundMove = Pick<FtpMoveExecution, "dir" | "destination" | "authUser"> & {
    reservationId: string;
    move: FtpMoveOperation;
    parent?: FtpMoveOperation;
    copy: Pick<FtpOperationDetails, "id" | "status">;
    deletion?: Pick<FtpOperationDetails, "id" | "status">;
    entries?: FtpMoveExecution["entries"];
    onEntry?: FtpMoveExecution["onEntry"];
    onComplete?: FtpMoveExecution["onComplete"];
};

export type FtpMoveRollback = FtpMoveOperation &
    Pick<FtpRestoreMoveParams, "authUser" | "operationId"> & {
        mode: FtpRestoreMoveParams["mode"] | "copy";
        children?: string[];
        parent?: FtpMoveOperation;
    };

export type FtpMoveItemTracking = Pick<FtpMoveOperation, "items">;

export type FtpMoveDirectories = Pick<FtpMoveExecution, "dir" | "destination" | "authUser">;

export type FtpMoveDirectoryRefresh = FtpMoveDirectories & Pick<FtpDirectoryListParams, "onConnectionFailure">;

export type FtpTrackedItemStatusUpdate = { item: FtpOperationItem; status: FtpOperationItemStatus };

export type FtpMoveFailure = Pick<FtpCopyFailure, "error" | "connectionLost"> &
    Pick<FtpMoveExecution, "authUser"> & {
        id?: string;
    };

export type FtpCopyTargetCleanup = Omit<FtpCopyCleanupParams, "id"> &
    Pick<FtpDeleteParams, "operationId" | "onConnectionFailure">;

export type FtpMoveEntryLookup = FtpMoveItemTracking &
    Pick<FtpDirectoryListParams, "dir" | "authUser" | "onConnectionFailure"> &
    Partial<Pick<FtpMoveDirectories, "destination">>;
