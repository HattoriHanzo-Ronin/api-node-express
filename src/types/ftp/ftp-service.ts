import type { FILE_TYPE } from "../../config/constants.js";
import type { FtpPoolType, FtpSessionUser } from "./ftp-connection-manager.js";

export type FtpEntryType = (typeof FILE_TYPE)[keyof typeof FILE_TYPE];

export type FtpEntry = { name: string; type: FtpEntryType };

export type FtpAuthParams = { authUser: FtpSessionUser };

export type FtpDirectoryParams = FtpAuthParams & { dir: string };

export type FtpDirectoryListParams = FtpDirectoryParams & {
    onConnectionFailure?: () => void;
} & ({ watcher: true; pool?: never } | { watcher?: false; pool?: Exclude<FtpPoolType, "watcher"> });

export type FtpOwnerParams = { ownerId: string };

export type FtpThumbnailResult<Thumbnail> = { name: string; thumbnail: Thumbnail | null };

export type FtpThumbnailsParams<Thumbnail> = FtpDirectoryParams & {
    names: string[];
    callback: (result: FtpThumbnailResult<Thumbnail>) => Promise<void>;
};

export type FtpMediaParams<Stream> = { id: string; range?: string; method: string; stream: Stream };

export type FtpMutationCheckpoint = { onApplying?: (destinationPath: string) => Promise<void> };

export type FtpMakeDirParams = FtpDirectoryParams & FtpMutationCheckpoint & { name: string };

export type FtpEntriesParams = FtpDirectoryParams & { entries: FtpEntry[] };

export type FtpDirectoryReader<SourceEntry> = (dir: string) => Promise<SourceEntry[]>;

export type FtpTransferCompletion<SourceEntry> = Pick<FtpDirectoryListParams, "onConnectionFailure"> & {
    list?: FtpDirectoryReader<SourceEntry>;
};

export type FtpMoveParams<SourceEntry = unknown> = FtpEntriesParams & {
    destination: string;
    onEntry: (entry: FtpEntry, newName: string) => Promise<void>;
    onComplete?: (params: FtpTransferCompletion<SourceEntry>) => Promise<void>;
};

export type FtpMovePending = { id: string; entries: FtpEntry[]; deferred?: number[] };

export type FtpMoveRollbackItem = { sourcePath: string; destinationPath: string; type: FtpEntryType; copied: boolean };

export type FtpFinishMoveParams = FtpAuthParams & { id: string } & (
        { rollback: true; copied?: FtpMoveRollbackItem[] } | { rollback: false; copied?: never }
    );

export type FtpCopyPlan = { sourcePath: string; destinationPath: string };

export type FtpCopyRecoveryTarget = Pick<FtpCopyPlan, "destinationPath"> & {
    partial: boolean;
    resolveCollision?: boolean;
};

export type FtpCopyFailure = {
    error: unknown;
    connectionLost: boolean;
    cleanup: () => Promise<boolean>;
    forStartedItems: (callback: (params: { index: number }) => Promise<void>) => Promise<void>;
};

export type FtpMoveExecutionParams<SourceEntry = unknown> = FtpMoveParams<SourceEntry> &
    Pick<FtpCopyParams, "recoveryTargets" | "onStart" | "onApplied"> & {
        operationId?: string;
        onPrepared?: (params: { plans: FtpCopyPlan[] }) => Promise<string>;
        onDeferred?: (params: { index: number }) => Promise<void>;
        onFailure?: (params: { connectionLost: boolean; reservationId?: string }) => Promise<void>;
    };

export type FtpCopyParams<SourceEntry = unknown> = Omit<FtpMoveParams<SourceEntry>, "onEntry"> & {
    operationId?: string;
    onEntry?: FtpMoveParams["onEntry"];
    recoveryTargets?: FtpCopyRecoveryTarget[];
    onPrepared?: (params: { plans: FtpCopyPlan[] }) => Promise<void>;
    onStart?: (params: { index: number; destinationPath: string }) => Promise<void>;
    onApplied?: (params: { index: number }) => Promise<void>;
    onFailure?: (params: FtpCopyFailure) => Promise<void>;
};

export type FtpRestoreMoveParams = FtpAuthParams & {
    paths: (FtpCopyPlan & { partial?: boolean })[];
    mode: "rename" | "delete";
    operationId?: string;
    onRestoring: (params: { index: number }) => Promise<void>;
    onRestored: (params: { index: number }) => Promise<void>;
    onConnectionFailure: () => void;
};

export type FtpMoveReservationParams = Pick<FtpRestoreMoveParams, "authUser" | "paths"> & {
    id: string;
    execute: () => Promise<void>;
};

export type FtpRenameParams = FtpDirectoryParams & FtpMutationCheckpoint & { entry: FtpEntry; newName: string };

export type FtpTransferEntry = { path: string; type: FtpEntryType; size?: number };

export type FtpUploadLifecycle = {
    operationId?: string;
    start: (params: { root: string; destination: string }) => Promise<void>;
    applied: (params: { root: string }) => Promise<void>;
    restoring: (params: { root: string }) => Promise<void>;
    restored: (params: { root: string }) => Promise<void>;
};

export type FtpCreateUploadParams = FtpDirectoryParams & {
    entries: FtpTransferEntry[];
    onPrepared?: (params: { id: string; entries: FtpTransferEntry[] }) => Promise<FtpUploadLifecycle>;
    onExpired?: (params: { id: string }) => Promise<void>;
};

export type FtpTransferParams = FtpAuthParams & { id: string };

export type FtpUploadRollbackResult = {
    failed: boolean;
    connectionLost: boolean;
    durationMs: number;
    sizeBytes: number;
};

export type FtpCompleteUploadParams<Result> = FtpTransferParams & {
    onComplete: (params: Pick<FtpDirectoryListParams, "dir" | "onConnectionFailure">) => Promise<Result>;
};

export type FtpTransferFileParams = FtpTransferParams & { entryPath: string; offset?: number };

export type FtpUploadParams<File> = FtpTransferFileParams & { file?: File };

export type FtpDownloadParams<Stream> = FtpTransferFileParams & { stream: Stream };

export type FtpDeleteParams<SourceEntry = unknown> = FtpDirectoryParams &
    ({ entries: FtpEntry[]; recovery?: false } | { entries: Pick<FtpEntry, "name">[]; recovery: true }) & {
        operationId?: string;
        onEntry?: (entry: FtpEntry) => Promise<void>;
        onStart?: (entry: Pick<FtpEntry, "name">) => Promise<void>;
        onApplied?: (entry: Pick<FtpEntry, "name">) => Promise<void>;
        onConnectionFailure?: () => void;
        onComplete?: (params: { list: FtpDirectoryReader<SourceEntry> }) => Promise<void>;
        recursive?: boolean;
    };

export type FtpUploadSession = { id: string; entries: FtpTransferEntry[] };

export type FtpDownloadFileEntry = { path: string; type: "FILE"; size: number };

export type FtpDownloadDirectoryEntry = { path: string; type: "DIR" };

export type FtpDownloadManifestEntry = FtpDownloadFileEntry | FtpDownloadDirectoryEntry;

export type FtpDownloadSession = { id: string; entries: FtpDownloadManifestEntry[]; totalBytes: number };
