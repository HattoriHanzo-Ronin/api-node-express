import type { FtpMoveResponse } from "./ftp-facade.js";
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
import type {
    FtpOperationItem,
    FtpOperationInsertedItem,
    FtpOperationItemStatus
} from "../ftp-operations/ftp-operation-items-model.js";
import type { FTP_OPERATION_TYPE } from "../../config/constants.js";
import type { FtpPersistableOperationType } from "../ftp-operations/ftp-operations-model.js";
import type { FtpOperationCreate, FtpOperationCreated } from "../ftp-operations/ftp-operations-facade.js";
import type {
    FtpCopyPlan,
    FtpCopyFailure,
    FtpCopyParams,
    FtpEntriesParams,
    FtpDeleteParams,
    FtpDirectoryListParams,
    FtpDirectoryReader,
    FtpDirectoryParams,
    FtpMoveExecutionParams,
    FtpMoveParams,
    FtpOwnerParams,
    FtpRestoreMoveParams,
    FtpTransferCompletion
} from "./ftp-service.js";

export type FtpFacadeDependencies<Transaction = unknown> = {
    ftpService: FtpService<ServerResponse, FtpDownloadStream, UploadedFile, Buffer, FtpSourceEntry>;
    ftpMapper: FtpMapper<FtpSourceEntry>;
    memoryCache: Cache<MemoryCacheMap<Buffer>>;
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

export type FtpWatchDirectoryParams = FtpDirectoryParams &
    ({ entries: FtpEntrySource[]; hash?: never } | { entries?: never; hash: string });

export type FtpNotificationParams = { authUser: FtpSessionUser; dir: string; version: string };

export type FtpRollbackUploadParams = FtpFacadeTransferParams & { cancelled: boolean; expired?: boolean };

export type FtpCompletionLogParams = Pick<FtpRecoverOperationParams, "authUser"> & {
    operation: FtpPersistableOperationType;
    operationId?: string;
    started: number;
};

export type FtpRecoveryLogParams = FtpRecoverOperationParams & {
    started: number;
    outcome?: "completed" | "rolled_back" | "cleaned";
};

export type FtpRecoverOperationParams = { operation: FtpOperationDetails; authUser: FtpSessionUser };

export type FtpPendingRecoveryParams = FtpOwnerParams & {
    type: (typeof FTP_OPERATION_TYPE)["copy" | "move" | "delete" | "upload"];
    operations: FtpOperationDetails[];
};

export type FtpOperationCleanupParams = Pick<FtpOperationDetails, "id" | "items"> &
    Pick<FtpRecoverOperationParams, "authUser">;

export type FtpCopyTrackingParams = Pick<FtpOperationCreated, "id" | "items"> &
    Pick<FtpRecoverOperationParams, "authUser"> & { recovering?: boolean };

export type FtpCopyTrackingCallbacks = Required<Pick<FtpCopyParams, "onStart" | "onApplied">> & {
    onFailure: (failure: FtpCopyFailure) => Promise<never>;
};

export type FtpOperationFailure = Pick<FtpCopyFailure, "error" | "connectionLost"> &
    FtpOwnerParams & { operation: "copy" | "move"; id?: string };

export type FtpMoveOperation = Pick<FtpOperationDetails, "id" | "items">;

export type FtpMoveExecution = Pick<
    FtpMoveExecutionParams<FtpSourceEntry>,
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

export type FtpMoveDirectoryNotification = FtpMoveDirectories & { result: FtpMoveResponse };

export type FtpMoveDirectoryRefresh = FtpMoveDirectories & FtpTransferCompletion<FtpSourceEntry>;

export type FtpTrackedOperationItems = { items: (FtpOperationItem | FtpOperationInsertedItem)[] };

export type FtpTrackedItemStatusUpdate = {
    item: FtpTrackedOperationItems["items"][number];
    status: FtpOperationItemStatus;
};

export type FtpRollbackTargetCleanup = Omit<FtpOperationCleanupParams, "id"> &
    Pick<FtpDeleteParams, "operationId" | "onConnectionFailure">;

export type FtpMoveEntryLookup = FtpMoveItemTracking &
    Pick<FtpDirectoryListParams, "dir" | "authUser" | "onConnectionFailure"> &
    Partial<Pick<FtpMoveDirectories, "destination">>;

export type FtpRunQueued<Result> = {
    authUser: FtpSessionUser;
    type: FtpPersistableOperationType;
    items?: FtpQueuedItems;
    execute: () => Promise<Result>;
    recovering?: FtpOperationDetails;
};

export type FtpQueuedRequest = {
    checkpoint?: Promise<FtpOperationCreated>;
    active: boolean;
    connectionLost: boolean;
    started: boolean;
    recovering: boolean;
    prepared?: FtpOperationCreated;
    mutation?: ReturnType<FtpOperationsFacade<unknown>["updateItemDestination"]>;
    finished: Promise<void>;
};

export type FtpQueuedMoveParams = Omit<FtpMoveParams, "onEntry" | "onComplete">;

export type FtpQueuedDestination = Pick<FtpOperationItem, "destination_path">;

export type FtpFacadeDirectoryList = Omit<FtpDirectoryListParams, "watcher"> & {
    list?: FtpDirectoryReader<FtpSourceEntry>;
};

export type FtpQueuedEntries = Pick<FtpEntriesParams, "dir" | "entries"> & {
    destination?: FtpMoveParams["destination"];
};

export type FtpQueuedItems = FtpOperationCreate<unknown>["items"];

export type FtpPreparedOperation = FtpOperationCreated & { items: FtpOperationItem[] };

export type FtpOperationPreparation = Pick<FtpDirectoryParams, "authUser"> & {
    plans: FtpCopyPlan[];
    type: (typeof FTP_OPERATION_TYPE)["copy" | "move"];
    onPrepared: (operation: FtpPreparedOperation) => void;
};
