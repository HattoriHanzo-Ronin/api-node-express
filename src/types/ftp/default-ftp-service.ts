import type SftpClient from "ssh2-sftp-client";
import type { Readable, Transform, Writable } from "node:stream";
import type { FTP_TRANSFER_TYPE } from "../../config/constants.js";
import type ApiError from "../../utils/error/api-error.js";
import type FtpConnectionManager from "../../utils/connection/ftp/manager/ftp-connection-manager.js";
import type SftpMonitorService from "../../services/sftp-monitor-service.js";
import type { SftpStorageError } from "../sftp-monitor/sftp-monitor-service.js";
import type { FtpSessionUser, Release } from "./ftp-connection-manager.js";
import type {
    FtpCompleteUploadParams,
    FtpDirectoryListParams,
    FtpDownloadManifestEntry,
    FtpEntry,
    FtpMoveRollbackItem,
    FtpRestoreMoveParams,
    FtpUploadLifecycle,
    FtpTransferEntry
} from "./ftp-service.js";

export type FtpSourceEntry = Awaited<ReturnType<SftpClient["list"]>>[number];

export type FtpDownloadStream = Writable & {
    readonly headersSent?: boolean;
    setHeader?: (name: string, value: number) => unknown;
};

export type FtpServiceDependencies<Client> = {
    ftpConnectionManager: FtpConnectionManager<Client>;
    sftpMonitorService: SftpMonitorService;
};

export type FtpUploadDirectoryEntry = FtpTransferEntry & { type: "DIR"; uploaded: true };

export type FtpUploadFileEntry = FtpTransferEntry & {
    type: "FILE";
    uploaded: boolean;
    uploading: boolean;
    receivedBytes: number;
    remotePath?: string;
};

export type FtpUploadEntry = FtpUploadDirectoryEntry | FtpUploadFileEntry;

export type FtpUploadFailure = { ownerId: string; error: ApiError };

export type FtpUploadState = {
    type: (typeof FTP_TRANSFER_TYPE)["upload"];
    dir: string;
    id: string;
    ownerId: string;
    startedAt: number;
    entries: Map<string, FtpUploadEntry>;
    createdDirs: Set<string>;
    fileLocks: Map<string, Release>;
    activeStreams: Set<Readable | Writable>;
    activeUploads: Set<Promise<void>>;
    lifecycle?: FtpUploadLifecycle;
    onExpired?: (params: { id: string }) => Promise<void>;
    startedRoots: Set<string>;
    appliedRoots: Set<string>;
    cancelled?: boolean;
    connectionLost?: boolean;
    protectedDirs: string[];
    timeout?: NodeJS.Timeout;
    releaseLocks?: Release;
    releaseEntryLocks?: Release;
};

export type FtpDownloadState = {
    type: (typeof FTP_TRANSFER_TYPE)["download"];
    dir: string;
    ownerId: string;
    startedAt: number;
    timeout?: NodeJS.Timeout;
    releaseLocks?: Release;
    entries: FtpDownloadManifestEntry[];
    completedEntries: Set<string>;
    activeDownloads: Set<AbortController>;
    completionLogged?: boolean;
    cancelled?: boolean;
};

export type FtpCompleteUploadInput = Omit<FtpCompleteUploadParams<unknown>, "onComplete"> &
    Partial<Pick<FtpCompleteUploadParams<unknown>, "onComplete">>;

export type FtpTransferCleanupParams = { session?: FtpTransferState };

export type FtpSizeValidatorParams = { expectedSize: number };

export type FtpTransferState = FtpUploadState | FtpDownloadState;

export type FtpDownloadCompletionParams = { id: string; session: FtpDownloadState };

export type FtpTransferSessionParams = { id: string; session: FtpTransferState };

export type FtpTransferCancellationLog = FtpTransferSessionParams & { message: string };

export type FtpMediaState = {
    size: number;
    signal: AbortSignal;
    createReadStream: (params: { start: number; end: number }) => Readable;
};

export type FtpChunkCounter = Transform & { size: number };

export type FtpThumbnailParams = Pick<FtpMediaState, "size" | "signal"> & {
    client: SftpClient;
    remotePath: string;
    id: string;
    ownerId: string;
    batchId?: string;
};

export type FtpCopyEntryParams = {
    client: SftpClient;
    sourcePath: string;
    destinationPath: string;
    type: FtpEntry["type"];
    createdFiles?: string[];
    createdDirs?: string[];
    onCreated?: () => void;
    onWriteFailure?: (params: { error: unknown; destinationPath: string }) => Promise<void>;
    signal?: AbortSignal;
};

export type FtpWriteErrorParams = {
    error: unknown;
    ownerId: string;
    timestamp: number;
    context: string;
    monitorError?: SftpStorageError | null;
};

export type FtpCopyCleanupParams = Pick<FtpCopyEntryParams, "client"> &
    Required<Pick<FtpCopyEntryParams, "createdFiles" | "createdDirs">> & {
        ownerId: string;
    };

export type FtpDeleteEntryParams = Pick<FtpCopyEntryParams, "client" | "type"> & {
    remotePath: string;
    recursive?: boolean;
};

export type FtpRestoreMovedEntryParams = Pick<
    FtpCopyEntryParams,
    "client" | "sourcePath" | "destinationPath" | "type" | "signal"
> & {
    mode: FtpRestoreMoveParams["mode"];
    ownerId: string;
};

export type FtpRestoreCopiedEntryParams = FtpCopyEntryParams & { repairPartial?: boolean };

export type FtpPendingMove = { ownerId: string; moved: FtpMoveRollbackItem[] };

export type FtpDownloadEntriesParams = {
    client: SftpClient;
    remoteDir: string;
    entries: FtpEntry[] | FtpSourceEntry[];
    relativeDir?: string;
};

export type FtpDownloadEntry = { name: string; remotePath: string } & (
    | { type: "DIR" }
    | { type: "FILE"; size: number }
);

export type FtpRangeParams = { source?: string; size: number };

export type FtpRange = { start: number; end: number; partial: boolean };

export type FtpAvailableNameParams = { name: string; list: Array<{ name: string }> };

export type FtpChunkCounterParams = { entry: FtpUploadEntry; offset: number; maxSize: number };

export type FtpTransferLookup = {
    id: string;
    ownerId: string;
    type?: (typeof FTP_TRANSFER_TYPE)[keyof typeof FTP_TRANSFER_TYPE];
};

export type FtpAvailablePathParams = {
    dir: string;
    pool: NonNullable<FtpDirectoryListParams["pool"]>;
    name: string;
    reservedNames?: string[];
    protectedPath?: boolean;
    authUser: FtpSessionUser;
    onConnectionFailure?: () => void;
};

export type FtpRenameAvailableParams = {
    client: SftpClient;
    sourcePath: string;
    destinationPath: string;
    onFailure?: (timestamp: number) => void;
};

export type FtpMissingDirectoriesParams = { client: SftpClient; remoteDir: string; directories: Set<string> };
