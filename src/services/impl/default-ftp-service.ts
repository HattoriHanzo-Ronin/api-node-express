import type { ServerResponse } from "node:http";
import type { UploadedFile } from "../../types/middlewares/middlewares.js";
import type { ApiErrorOptions } from "../../types/utils/api-error.js";
import type { FtpSessionUser, Release } from "../../types/ftp/ftp-connection-manager.js";
import type SftpClient from "ssh2-sftp-client";
import type FtpService from "../ftp-service.js";
import type {
    FtpDownloadStream,
    FtpSourceEntry,
    FtpServiceDependencies,
    FtpCompleteUploadInput,
    FtpTransferCleanupParams,
    FtpSizeValidatorParams,
    FtpTransferState,
    FtpMediaState,
    FtpUploadState,
    FtpUploadEntry,
    FtpUploadListingParams,
    FtpDownloadState,
    FtpDownloadCompletionParams,
    FtpTransferCancellationLog,
    FtpChunkCounter,
    FtpThumbnailParams,
    FtpCopyEntryParams,
    FtpCopyCleanupParams,
    FtpDeleteEntryParams,
    FtpPendingMove,
    FtpDownloadEntriesParams,
    FtpDownloadEntry,
    FtpRangeParams,
    FtpRange,
    FtpAvailableNameParams,
    FtpChunkCounterParams,
    FtpTransferLookup,
    FtpAvailablePathParams,
    FtpRenameAvailableParams,
    FtpRestoreMovedEntryParams,
    FtpRestoreCopiedEntryParams,
    FtpMissingDirectoriesParams
} from "../../types/ftp/default-ftp-service.js";
import type {
    FtpCompleteUploadParams,
    FtpCopyParams,
    FtpCopyPlan,
    FtpDirectoryParams,
    FtpDirectoryReader,
    FtpDownloadFileEntry,
    FtpDownloadManifestEntry,
    FtpCreateUploadParams,
    FtpDeleteParams,
    FtpDirectoryListParams,
    FtpDownloadParams,
    FtpEntriesParams,
    FtpMakeDirParams,
    FtpMediaParams,
    FtpMoveExecutionParams,
    FtpRestoreMoveParams,
    FtpMoveReservationParams,
    FtpFinishMoveParams,
    FtpMovePending,
    FtpMoveRollbackItem,
    FtpEntry,
    FtpOwnerParams,
    FtpRenameParams,
    FtpThumbnailsParams,
    FtpTransferParams,
    FtpUploadParams,
    FtpUploadRollbackResult
} from "../../types/ftp/ftp-service.js";
import { randomUUID } from "node:crypto";
import { PassThrough, Transform } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import path from "node:path";
import ApiError from "../../utils/error/api-error.js";
import { FILE_TYPE, FTP_TRANSFER_TYPE } from "../../config/constants.js";
import API_ERROR from "../../config/errors.js";
import ENV from "../../config/environment.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";

const { backgroundFailed } = LOG_EVENT;

const {
    ftpMediaSessionTimeout,
    ftpTransferSessionTimeout,
    ftpMaxUploadChunkSize,
    ftpMaxThumbnailSize,
    thumbnailGeneratorUrl
} = ENV;
const { dir: dirType, file: fileType } = FILE_TYPE;
const {
    ftpUploadFailed,
    ftpUploadChunkTooLarge,
    ftpUploadSizeExceeded,
    ftpDownloadFailed,
    ftpDownloadStale,
    ftpDirFailed,
    ftpMkdirFailed,
    ftpCopyFailed,
    ftpMoveFailed,
    ftpRenameFailed,
    ftpDeleteFailed,
    ftpThumbnailFailed,
    ftpThumbnailTooLarge,
    ftpFileRequired,
    ftpPoolRestoreFailed,
    ftpQueuePersistenceFailed
} = API_ERROR;

/**
 * Default FTP service
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultFtpService implements FtpService<
    ServerResponse,
    FtpDownloadStream,
    UploadedFile,
    Buffer,
    FtpSourceEntry
> {
    private static readonly LOGGER = Logger.getLogger(DefaultFtpService);
    private readonly dependencies: FtpServiceDependencies<SftpClient>;
    private readonly transferSessions = new Map<string, FtpTransferState>();
    private readonly mediaSessions = new Map<string, FtpMediaState>();
    private readonly pendingMoves = new Map<string, FtpPendingMove>();

    constructor(dependencies: FtpServiceDependencies<SftpClient>) {
        this.dependencies = dependencies;
    }

    /**
     * Returns whether a user session is active
     *
     * @param params.ownerId User identifier
     * @returns Whether the session is active
     */
    isSessionActive({ ownerId }: FtpOwnerParams) {
        return this.dependencies.ftpConnectionManager.isActive({ ownerId });
    }

    /**
     * Returns a directory's entries
     *
     * @param params.dir Directory path
     * @param {FtpSessionUser} params.authUser Authenticated user
     * @param [params.watcher] Disabled for this listing
     * @param [params.pool] Pool used by the operation requesting the listing
     * @param [params.onConnectionFailure] Callback when the connection closes
     * @returns Directory entries
     */
    async dir(params: FtpDirectoryListParams & { watcher?: false }): Promise<FtpSourceEntry[]>;

    /**
     * Returns a directory's entries
     *
     * @param params.dir Directory path
     * @param {FtpDirectoryListParams["authUser"]} params.authUser Authenticated user
     * @param [params.watcher] Whether the request is a background watch
     * @param [params.pool] Pool used by the operation requesting the listing
     * @param [params.onConnectionFailure] Callback when the connection closes
     * @returns Directory entries or undefined if skipped
     */
    async dir(params: FtpDirectoryListParams): Promise<FtpSourceEntry[] | undefined>;
    async dir({
        dir,
        authUser,
        watcher = false,
        pool = "interactive",
        onConnectionFailure
    }: FtpDirectoryListParams): Promise<FtpSourceEntry[] | undefined> {
        try {
            return await this.dependencies.ftpConnectionManager.execute({
                authUser,
                pool: watcher ? "watcher" : pool,
                readOnly: true,
                paths: watcher ? [dir] : [],
                skipLocked: watcher,
                onConnectionFailure,
                callback: ({ client }) => client.list(dir)
            });
        } catch (err) {
            if (onConnectionFailure) {
                throw err;
            }

            throw DefaultFtpService.ftpError({
                message: "Error al listar la carpeta",
                apiError: ftpDirFailed,
                cause: err,
                context: `User: ${authUser.id}\nDirectory: ${dir}\nPool: ${watcher ? "watcher" : pool}`
            });
        }
    }

    /**
     * Generates thumbnails for directory entries
     *
     * @param params.dir Directory path
     * @param params.names File names
     * @param {FtpThumbnailsParams<Buffer>["authUser"]} params.authUser Authenticated user
     * @param params.callback Thumbnail callback
     */
    async getThumbnails({ dir, names, authUser, callback }: FtpThumbnailsParams<Buffer>) {
        const batchId = randomUUID();
        const controller = new AbortController();
        const { signal } = controller;
        try {
            await this.dependencies.ftpConnectionManager.execute({
                authUser,
                pool: "thumbnail",
                readOnly: true,
                onConnectionFailure: () => {
                    controller.abort();
                },
                callback: async ({ client }) => {
                    const entries = await Promise.all(
                        names.map(async (name) => {
                            const remotePath = path.posix.join(dir, name);
                            try {
                                const { size } = await client.stat(remotePath);
                                return { id: randomUUID(), name, remotePath, size };
                            } catch (error) {
                                signal.throwIfAborted();
                                if (!(error instanceof ApiError)) {
                                    DefaultFtpService.LOGGER.warn({
                                        event: backgroundFailed,
                                        message: "Thumbnail file inspection failed",
                                        context: `User: ${authUser.id}\nBatch: ${batchId}\nFile: ${name}`,
                                        error
                                    });
                                }

                                return { id: randomUUID(), name, remotePath, size: 0 };
                            }
                        })
                    );
                    signal.throwIfAborted();
                    const files = entries.filter(({ size }) => size > 0).map(({ id, size }) => ({ id, size }));
                    let registered = false;
                    if (files.length) {
                        try {
                            const response = await fetch(`${thumbnailGeneratorUrl}/thumbnail/batches`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ id: batchId, userId: authUser.id, files }),
                                signal: AbortSignal.any([signal, AbortSignal.timeout(ftpMediaSessionTimeout)])
                            });
                            registered = response.ok;
                            if (!registered) {
                                DefaultFtpService.LOGGER.warn({
                                    event: backgroundFailed,
                                    message: "Thumbnail batch registration failed",
                                    context: `User: ${authUser.id}\nBatch: ${batchId}\nHTTP status: ${response.status}`
                                });
                            }
                        } catch (error) {
                            signal.throwIfAborted();
                            DefaultFtpService.LOGGER.warn({
                                event: backgroundFailed,
                                message: "Thumbnail batch registration failed",
                                context: `User: ${authUser.id}\nBatch: ${batchId}`,
                                error
                            });
                        }
                    }

                    const results = await Promise.allSettled(
                        entries.map(async ({ id, name, remotePath, size }) => {
                            let thumbnail;
                            try {
                                thumbnail = await this.createThumbnail({
                                    client,
                                    remotePath,
                                    size,
                                    id,
                                    signal,
                                    batchId: registered ? batchId : undefined
                                });
                            } catch (error) {
                                signal.throwIfAborted();
                                if (!(error instanceof ApiError)) {
                                    DefaultFtpService.LOGGER.warn({
                                        event: backgroundFailed,
                                        message: "Thumbnail generation failed",
                                        context: `User: ${authUser.id}\nBatch: ${batchId}\nFile: ${name}`,
                                        error
                                    });
                                }

                                thumbnail = null;
                            }

                            signal.throwIfAborted();
                            await callback({ name, thumbnail });
                        })
                    );
                    const failed = results.find((result) => result.status === "rejected");
                    if (failed?.status === "rejected") {
                        throw failed.reason;
                    }
                }
            });
        } catch (err) {
            throw DefaultFtpService.ftpError({
                message: "Error al generar las miniaturas",
                cause: err,
                apiError: ftpThumbnailFailed,
                context: `User: ${authUser.id}\nBatch: ${batchId}`
            });
        }
    }

    /**
     * Streams a temporary media session
     *
     * @param params.id Media session identifier
     * @param params.range Requested range
     * @param params.method HTTP method
     * @param params.stream Destination stream
     */
    async streamMedia({ id, range, method, stream }: FtpMediaParams<ServerResponse>) {
        const session = this.mediaSessions.get(id);
        if (!session) {
            stream.statusCode = 204;
            stream.end();
            return;
        }

        const { size, createReadStream, signal } = session;
        signal.throwIfAborted();
        const { start, end, partial } = DefaultFtpService.getRange({ source: range, size });
        if (start > end || start >= size) {
            stream.writeHead(416, { "Content-Range": `bytes */${size}` });
            stream.end();
            return;
        }

        const headers: Record<string, string | number> = {
            "Accept-Ranges": "bytes",
            "Content-Length": end - start + 1
        };
        if (partial) {
            headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
        }

        stream.writeHead(partial ? 206 : 200, headers);
        if (method === "HEAD") {
            stream.end();
            return;
        }

        const source = createReadStream({ start, end });
        let responseClosed = false;
        let sourceFailed = false;
        const onClose = () => {
            responseClosed = !stream.writableFinished;
        };
        const onSourceError = () => {
            if (!responseClosed) {
                sourceFailed = true;
            }
        };
        const onSourceClose = () => {
            if (!responseClosed && !source.readableEnded) {
                sourceFailed = true;
            }
        };
        stream.once("close", onClose);
        source.once("error", onSourceError);
        source.once("close", onSourceClose);
        try {
            await pipeline(source, stream, { signal });
        } catch (error) {
            if (
                responseClosed &&
                !sourceFailed &&
                error instanceof Error &&
                "code" in error &&
                error.code === "ERR_STREAM_PREMATURE_CLOSE"
            ) {
                return;
            }

            throw error;
        } finally {
            stream.off("close", onClose);
            source.off("error", onSourceError);
            source.off("close", onSourceClose);
        }
    }

    /**
     * Creates a directory
     *
     * @param params.dir Parent directory
     * @param params.name Directory name
     * @param {FtpMakeDirParams["authUser"]} params.authUser Authenticated user
     * @param [params.onApplying] Checkpoint before creating the directory
     */
    async makeDir({ dir, name, authUser, onApplying }: FtpMakeDirParams) {
        try {
            let connectionLost = false;
            let remotePath = await this.getAvailableRemotePath({ pool: "interactive", dir, name, authUser });
            while (true) {
                const collision = await this.dependencies.ftpConnectionManager.execute({
                    authUser,
                    pool: "interactive",
                    paths: [remotePath],
                    onConnectionFailure: () => {
                        connectionLost = true;
                    },
                    callback: async ({ client }) => {
                        if (await client.exists(remotePath)) {
                            return true;
                        }

                        await onApplying?.(remotePath);
                        if (connectionLost) {
                            return false;
                        }

                        try {
                            const result = await client.mkdir(remotePath);
                            return result.endsWith(" already exists");
                        } catch (error) {
                            if (await client.exists(remotePath)) {
                                return true;
                            }

                            throw error;
                        }
                    }
                });
                if (!collision) {
                    return;
                }

                remotePath = await this.getAvailableRemotePath({ pool: "interactive", dir, name, authUser });
            }
        } catch (err) {
            throw DefaultFtpService.ftpError({
                message: "Error al crear la carpeta",
                apiError: ftpMkdirFailed,
                cause: err,
                context: `User: ${authUser.id}\nDirectory: ${dir}\nName: ${name}`
            });
        }
    }

    /**
     * Copies entries between directories
     *
     * @param params.dir Source directory
     * @param params.entries Entries to copy
     * @param params.destination Destination directory
     * @param {FtpCopyParams<FtpSourceEntry>["authUser"]} params.authUser Authenticated user
     * @param [params.operationId] Identifier of the operation holding a reservation
     * @param [params.onEntry] Entry callback
     * @param [params.onComplete] Completion callback with the final operation listings when available
     * @param [params.recoveryTargets] Exact destinations to resume in entry order
     * @param [params.onPrepared] Callback before the first destination is modified
     * @param [params.onStart] Callback before writing an entry
     * @param [params.onApplied] Callback after writing an entry
     * @param [params.onFailure] Callback with cleanup and started-item checkpoints before releasing locks
     */
    async copy({
        dir,
        entries,
        destination,
        authUser,
        operationId,
        onEntry,
        recoveryTargets,
        onPrepared,
        onStart,
        onApplied,
        onFailure,
        onComplete
    }: FtpCopyParams<FtpSourceEntry>) {
        let releaseSources: Release | undefined;
        const releaseDestinations: Release[] = [];
        const createdRoots = new Map<string, FtpEntry["type"]>();
        const startedItems = new Set<number>();
        let list: FtpDirectoryReader<FtpSourceEntry> | undefined;
        const controller = new AbortController();
        const { signal } = controller;
        const onConnectionFailure = onFailure ? () => controller.abort() : undefined;
        try {
            releaseSources = await this.dependencies.ftpConnectionManager.lockTransfer({
                authUser,
                ...(onConnectionFailure && { onConnectionFailure }),
                operationId,
                paths: [],
                sharedPaths: [
                    ...DefaultFtpService.getParentPaths({ dir }),
                    ...DefaultFtpService.getParentPaths({ dir: destination }),
                    ...entries.map((entry) => path.posix.join(dir, entry.name))
                ],
                treePaths: [],
                sharedTreePaths: entries
                    .filter((entry) => entry.type === dirType)
                    .map((entry) => path.posix.join(dir, entry.name))
            });
            const plans: FtpCopyPlan[] = [];
            for (const [index, { name }] of entries.entries()) {
                const destinationPath =
                    recoveryTargets?.[index]?.destinationPath ??
                    (await this.getAvailableRemotePath({
                        pool: "transfer",
                        dir: destination,
                        name,
                        reservedNames: plans.map(({ destinationPath }) => path.posix.basename(destinationPath)),
                        protectedPath: true,
                        onConnectionFailure,
                        authUser
                    }));
                plans.push({ sourcePath: path.posix.join(dir, name), destinationPath });
            }

            await onPrepared?.({ plans });
            for (const [index, entry] of entries.entries()) {
                const plan = plans[index];
                const { sourcePath } = plan;
                const recoveryTarget = recoveryTargets?.[index];
                let { destinationPath } = plan;
                const rejectedNames: string[] = [];
                while (true) {
                    const releaseDestination = await this.dependencies.ftpConnectionManager.lockTransfer({
                        authUser,
                        ...(onConnectionFailure && { onConnectionFailure }),
                        operationId,
                        paths: [destinationPath],
                        sharedPaths: [],
                        treePaths: operationId || entry.type === dirType ? [destinationPath] : []
                    });
                    let persisting: Promise<void> | undefined;
                    try {
                        const collision = await this.dependencies.ftpConnectionManager.execute({
                            authUser,
                            pool: "transfer",
                            transfer: true,
                            onConnectionFailure,
                            callback: async ({ client }) => {
                                if (onStart || recoveryTarget) {
                                    const existing = await client.exists(destinationPath);
                                    if (existing && !recoveryTarget?.partial) {
                                        return true;
                                    }

                                    ApiError.handle([
                                        {
                                            condition: Boolean(existing && existing !== "d" && existing !== "-"),
                                            message: "Tipo de archivo no compatible",
                                            apiError: ftpCopyFailed
                                        }
                                    ]);
                                    signal.throwIfAborted();
                                    if (existing) {
                                        await DefaultFtpService.deleteEntry({
                                            client,
                                            remotePath: destinationPath,
                                            type: existing === "d" ? dirType : fileType
                                        });
                                    }

                                    signal.throwIfAborted();
                                    persisting = onStart?.({ index, destinationPath });
                                    await persisting;
                                }

                                signal.throwIfAborted();
                                startedItems.add(index);
                                await DefaultFtpService.copyEntry({
                                    client,
                                    sourcePath,
                                    destinationPath,
                                    type: entry.type,
                                    onCreated: () => {
                                        createdRoots.set(destinationPath, entry.type);
                                    },
                                    signal
                                });
                                signal.throwIfAborted();
                                persisting = onApplied?.({ index });
                                await persisting;
                                signal.throwIfAborted();
                                if (onComplete && index === entries.length - 1) {
                                    const listing = await client.list(destination);
                                    list = async () => listing;
                                }

                                return false;
                            }
                        });
                        if (!collision) {
                            if (operationId) {
                                this.dependencies.ftpConnectionManager.holdTransfer({
                                    authUser,
                                    operationId,
                                    paths: [destinationPath],
                                    treePaths: [destinationPath],
                                    release: releaseDestination
                                });
                            } else {
                                releaseDestinations.push(releaseDestination);
                            }

                            break;
                        }

                        releaseDestination();
                    } catch (error) {
                        if (signal.aborted) {
                            if (persisting) {
                                await Promise.allSettled([persisting]);
                            }

                            releaseDestination();
                            throw error;
                        }

                        if (createdRoots.has(destinationPath)) {
                            releaseDestinations.push(releaseDestination);
                            throw error;
                        }

                        releaseDestination();
                        const collision = await this.dependencies.ftpConnectionManager.execute({
                            authUser,
                            pool: "transfer",
                            onConnectionFailure,
                            callback: ({ client }) => client.exists(destinationPath)
                        });
                        if (!collision) {
                            throw error;
                        }
                    }

                    ApiError.handle([
                        {
                            condition: Boolean(recoveryTarget && !recoveryTarget.resolveCollision),
                            message: "El destino de la copia está ocupado",
                            apiError: ftpCopyFailed
                        }
                    ]);
                    rejectedNames.push(path.posix.basename(destinationPath));
                    destinationPath = await this.getAvailableRemotePath({
                        pool: "transfer",
                        dir: destination,
                        name: entry.name,
                        reservedNames: [
                            ...rejectedNames,
                            ...plans
                                .filter((other) => other !== plan)
                                .map(({ destinationPath }) => path.posix.basename(destinationPath))
                        ],
                        protectedPath: true,
                        onConnectionFailure,
                        authUser
                    });
                    plan.destinationPath = destinationPath;
                }

                await onEntry?.(entry, path.posix.basename(destinationPath));
            }

            await onComplete?.({ list, onConnectionFailure });
        } catch (error) {
            if (onFailure && !this.dependencies.ftpConnectionManager.isActive({ ownerId: authUser.id })) {
                controller.abort();
            }

            const cleanup = async (): Promise<boolean> => {
                if (!createdRoots.size) {
                    return true;
                }

                const cleanupId = randomUUID();
                this.dependencies.ftpConnectionManager.holdTransfer({
                    authUser,
                    operationId: cleanupId,
                    paths: [...createdRoots.keys()],
                    treePaths: [...createdRoots]
                        .filter(([, type]) => type === dirType)
                        .map(([remotePath]) => remotePath),
                    sharedPaths: DefaultFtpService.getParentPaths({ dir: destination }),
                    release: () => {}
                });
                try {
                    await this.delete({
                        dir: destination,
                        entries: [...createdRoots].map(([remotePath, type]) => {
                            return {
                                name: path.posix.basename(remotePath),
                                type
                            };
                        }),
                        authUser,
                        operationId: cleanupId,
                        onConnectionFailure: () => controller.abort()
                    });
                    return true;
                } catch (error) {
                    if (signal.aborted) {
                        DefaultFtpService.LOGGER.warn({
                            event: backgroundFailed,
                            message: "SFTP copy cleanup connection closed",
                            context: `User: ${authUser.id}\nDirectory: ${destination}`,
                            error
                        });
                    }

                    return false;
                } finally {
                    this.dependencies.ftpConnectionManager.releaseReservation({ authUser, operationId: cleanupId });
                }
            };
            if (onFailure) {
                await onFailure({
                    error,
                    get connectionLost(): boolean {
                        return signal.aborted;
                    },
                    cleanup,
                    forStartedItems: async (callback) => {
                        for (const index of startedItems) {
                            await callback({ index });
                        }
                    }
                });
                throw error;
            }

            const failure = DefaultFtpService.ftpError({
                message: "Error al copiar los archivos",
                apiError: ftpCopyFailed,
                cause: error,
                context: `User: ${authUser.id}\nSource: ${dir}\nDestination: ${destination}`
            });
            try {
                await cleanup();
            } catch (cleanupError) {
                DefaultFtpService.LOGGER.warn({
                    event: backgroundFailed,
                    message: "SFTP copy cleanup failed",
                    context: `User: ${authUser.id}`,
                    error: cleanupError
                });
            }

            throw failure;
        } finally {
            releaseDestinations.forEach((release) => release());
            releaseSources?.();
        }
    }

    /**
     * Moves entries between directories
     *
     * @param params.dir Source directory
     * @param params.entries Entries to move
     * @param params.destination Destination directory
     * @param {FtpMoveExecutionParams<FtpSourceEntry>["authUser"]} params.authUser Authenticated user
     * @param params.onEntry Entry callback
     * @param [params.onComplete] Completion callback with the final operation listings when available
     * @param [params.recoveryTargets] Previously recorded destinations and whether a rename was in progress
     * @param [params.operationId] Previously recorded move identifier
     * @param [params.onPrepared] Records resolved paths and returns the move identifier before filesystem changes
     * @param [params.onStart] Callback before a rename
     * @param [params.onApplied] Callback after a confirmed rename
     * @param [params.onDeferred] Callback for a confirmed cross-volume rename failure
     * @param [params.onFailure] Failure and rollback callback
     * @returns Entries requiring a cross-volume move and their operation identifier
     */
    async move({
        dir,
        entries,
        destination,
        authUser,
        onEntry,
        onComplete,
        onPrepared,
        onStart,
        onApplied,
        onDeferred,
        onFailure,
        recoveryTargets,
        operationId
    }: FtpMoveExecutionParams<FtpSourceEntry>) {
        let releaseSources: Release | undefined;
        const releaseDestinations: Release[] = [];
        const moved: FtpMoveRollbackItem[] = [];
        const pending: FtpMovePending["entries"] = [];
        const lockedDestinations: string[] = [];
        let id = operationId;
        let retained = false;
        const deferred: number[] = [];
        let list: FtpDirectoryReader<FtpSourceEntry> | undefined;
        let connectionLost = false;
        const onConnectionFailure = () => {
            connectionLost = true;
        };
        let persisting: Promise<void> | undefined;
        const sources = entries.map(({ name }) => path.posix.join(dir, name));
        const sharedPaths = [
            ...DefaultFtpService.getParentPaths({ dir }),
            ...DefaultFtpService.getParentPaths({ dir: destination })
        ];
        const reserve = (): string => {
            id ??= randomUUID();
            const paths = [...sources, ...lockedDestinations];
            this.dependencies.ftpConnectionManager.holdTransfer({
                authUser,
                operationId: id,
                paths,
                sharedPaths,
                treePaths: paths,
                release: () => {
                    releaseDestinations.forEach((release) => release());
                    releaseSources?.();
                }
            });
            return id;
        };
        try {
            releaseSources = await this.dependencies.ftpConnectionManager.lockTransfer({
                authUser,
                onConnectionFailure,
                paths: sources,
                sharedPaths,
                treePaths: sources
            });
            const plans: FtpCopyPlan[] = [];
            const movedNames: string[] = [];
            if (onPrepared) {
                for (const { name } of entries) {
                    const destinationPath = await this.getAvailableRemotePath({
                        pool: "transfer",
                        dir: destination,
                        name,
                        reservedNames: plans.map(({ destinationPath }) => path.posix.basename(destinationPath)),
                        authUser,
                        protectedPath: true,
                        onConnectionFailure
                    });
                    plans.push({ sourcePath: path.posix.join(dir, name), destinationPath });
                }

                id = await onPrepared({ plans });
            }

            for (const [index, item] of entries.entries()) {
                const sourcePath = path.posix.join(dir, item.name);
                const recoveryTarget = recoveryTargets?.[index];
                let destinationPath =
                    recoveryTarget?.destinationPath ??
                    plans[index]?.destinationPath ??
                    (await this.getAvailableRemotePath({
                        pool: "transfer",
                        dir: destination,
                        name: item.name,
                        reservedNames: movedNames,
                        authUser,
                        protectedPath: true,
                        onConnectionFailure
                    }));
                let reconciled = false;
                let crossDevice = false;
                while (true) {
                    const releaseDestination = await this.dependencies.ftpConnectionManager.lockTransfer({
                        authUser,
                        onConnectionFailure,
                        paths: [destinationPath],
                        sharedPaths: [],
                        treePaths: [destinationPath]
                    });
                    let collision;
                    try {
                        collision = await this.dependencies.ftpConnectionManager.execute({
                            authUser,
                            pool: "transfer",
                            transfer: true,
                            onConnectionFailure,
                            callback: async ({ client }) => {
                                reconciled = recoveryTarget?.partial === true && !(await client.exists(sourcePath));
                                if (reconciled) {
                                    ApiError.handle([
                                        {
                                            condition: !(await client.exists(destinationPath)),
                                            message: "No se encontró el origen ni el destino del movimiento",
                                            apiError: ftpMoveFailed
                                        }
                                    ]);
                                }

                                if (!reconciled) {
                                    if (onStart && (await client.exists(destinationPath))) {
                                        return true;
                                    }

                                    if (connectionLost) {
                                        throw new Error("SFTP connection closed");
                                    }

                                    persisting = onStart?.({ index, destinationPath });
                                    await persisting;
                                    if (connectionLost) {
                                        throw new Error("SFTP connection closed");
                                    }

                                    let failedAt: number | undefined;
                                    try {
                                        const occupied = await DefaultFtpService.renameAvailable({
                                            client,
                                            sourcePath,
                                            destinationPath,
                                            onFailure: (timestamp) => {
                                                failedAt = timestamp;
                                            }
                                        });
                                        if (occupied) {
                                            return true;
                                        }
                                    } catch (error) {
                                        if (failedAt === undefined) {
                                            throw error;
                                        }

                                        const matched = await this.dependencies.sftpMonitorService.consume({
                                            userId: authUser.id,
                                            timestamp: failedAt,
                                            error: "EXDEV",
                                            origin: sourcePath,
                                            destination: destinationPath
                                        });
                                        if (!matched) {
                                            throw error;
                                        }

                                        crossDevice = true;
                                        return false;
                                    }
                                }

                                moved.push({ sourcePath, destinationPath, type: item.type, copied: false });
                                if (onComplete && !pending.length && index === entries.length - 1) {
                                    const origin = await client.list(dir);
                                    const target = await client.list(destination);
                                    list = async (directory) => (directory === dir ? origin : target);
                                }

                                return false;
                            }
                        });
                    } catch (error) {
                        releaseDestinations.push(releaseDestination);
                        lockedDestinations.push(destinationPath);
                        throw error;
                    }

                    if (!collision) {
                        releaseDestinations.push(releaseDestination);
                        lockedDestinations.push(destinationPath);
                        if (crossDevice) {
                            pending.push(item);
                            deferred.push(index);
                        }

                        break;
                    }

                    releaseDestination();
                    destinationPath = await this.getAvailableRemotePath({
                        pool: "transfer",
                        dir: destination,
                        name: item.name,
                        reservedNames: [
                            ...movedNames,
                            ...(recoveryTargets ?? plans)
                                .slice(index + 1)
                                .map(({ destinationPath }) => path.posix.basename(destinationPath))
                        ],
                        authUser,
                        protectedPath: true,
                        onConnectionFailure
                    });
                }

                const movedName = path.posix.basename(destinationPath);
                movedNames.push(movedName);
                if (crossDevice) {
                    await onDeferred?.({ index });
                    continue;
                }

                await onApplied?.({ index });
                if (!reconciled) {
                    await onEntry(item, movedName);
                }
            }

            if (pending.length) {
                const reservationId = reserve();
                this.pendingMoves.set(reservationId, { ownerId: authUser.id, moved });
                retained = true;
                return { id: reservationId, entries: pending, ...(onDeferred ? { deferred } : {}) };
            }

            await onComplete?.({ list, onConnectionFailure });
            return undefined;
        } catch (err) {
            if (onFailure) {
                connectionLost ||= !this.dependencies.ftpConnectionManager.isActive({ ownerId: authUser.id });
                if (persisting) {
                    await Promise.allSettled([persisting]);
                }

                if (connectionLost || !releaseSources) {
                    await onFailure({ connectionLost });
                } else {
                    const reservationId = reserve();
                    retained = true;
                    try {
                        await onFailure({ connectionLost, reservationId });
                    } finally {
                        this.dependencies.ftpConnectionManager.releaseReservation({
                            authUser,
                            operationId: reservationId
                        });
                    }
                }

                throw err;
            }

            const failure = DefaultFtpService.ftpError({
                message:
                    err instanceof ApiError && err.code === ftpMoveFailed ? err.message : "Error al mover los archivos",
                apiError: ftpMoveFailed,
                cause: err instanceof ApiError && err.code === ftpMoveFailed ? err.cause : err,
                context: `User: ${authUser.id}\nSource: ${dir}\nDestination: ${destination}`
            });
            await this.rollbackMove({ authUser, moved });

            throw failure;
        } finally {
            if (!retained) {
                releaseDestinations.forEach((release) => release());
                releaseSources?.();
            }
        }
    }

    /**
     * Finishes a move and releases its reserved paths
     *
     * @param params.id Move identifier
     * @param {FtpFinishMoveParams["authUser"]} params.authUser Authenticated user
     * @param params.rollback Whether to restore previously moved entries
     * @param [params.copied] Copied entries to restore when needed
     */
    async finishMove({ id, authUser, rollback, copied = [] }: FtpFinishMoveParams) {
        const pending = this.pendingMoves.get(id);
        ApiError.handle([
            {
                condition: !pending || pending.ownerId !== authUser.id,
                message: "El movimiento no existe",
                apiError: ftpMoveFailed
            }
        ]);
        try {
            if (rollback) {
                await this.rollbackMove({ authUser, moved: [...pending!.moved, ...copied] });
            }
        } finally {
            this.pendingMoves.delete(id);
            this.dependencies.ftpConnectionManager.releaseReservation({ authUser, operationId: id });
        }
    }

    /**
     * Reserves both sides of a recovered move until its phases finish
     *
     * @param params.id Move identifier
     * @param {FtpMoveReservationParams["authUser"]} params.authUser Session owner
     * @param params.paths Paths to reserve
     * @param params.execute Work to execute while holding the reservation
     */
    async withMoveReservation({ id, authUser, paths, execute }: FtpMoveReservationParams) {
        const roots = paths.flatMap(({ sourcePath, destinationPath }) => [sourcePath, destinationPath]);
        const sharedPaths = roots.flatMap((remotePath) => {
            return DefaultFtpService.getParentPaths({ dir: path.posix.dirname(remotePath) });
        });
        const release = await this.dependencies.ftpConnectionManager.lockTransfer({
            authUser,
            paths: roots,
            sharedPaths,
            treePaths: roots
        });
        try {
            this.dependencies.ftpConnectionManager.holdTransfer({
                authUser,
                operationId: id,
                paths: roots,
                sharedPaths,
                treePaths: roots,
                release
            });
        } catch (error) {
            release();
            throw error;
        }

        try {
            await execute();
        } finally {
            this.dependencies.ftpConnectionManager.releaseReservation({ authUser, operationId: id });
        }
    }

    /**
     * Restores the paths of a persisted move
     *
     * @param {FtpRestoreMoveParams["authUser"]} params.authUser Session owner
     * @param params.paths Recorded source and destination paths
     * @param params.mode Phase that was active before rollback
     * @param [params.operationId] Existing reservation identifier
     * @param params.onRestoring Callback before restoring an item
     * @param params.onRestored Callback after restoring an item
     * @param params.onConnectionFailure Connection failure callback
     */
    async restoreMove({
        authUser,
        paths,
        mode,
        operationId,
        onRestoring,
        onRestored,
        onConnectionFailure
    }: FtpRestoreMoveParams) {
        const controller = new AbortController();
        const { signal } = controller;
        const onDisconnect = () => {
            controller.abort();
            onConnectionFailure();
        };
        const reserved = paths.flatMap(({ sourcePath, destinationPath }) => [sourcePath, destinationPath]);
        const release = await this.dependencies.ftpConnectionManager.lockTransfer({
            authUser,
            operationId,
            paths: reserved,
            sharedPaths: reserved.flatMap((remotePath) => {
                return DefaultFtpService.getParentPaths({ dir: path.posix.dirname(remotePath) });
            }),
            treePaths: reserved,
            onConnectionFailure: onDisconnect
        });
        const failed: Error[] = [];
        try {
            for (const [index, { sourcePath, destinationPath, partial }] of [...paths.entries()].reverse()) {
                let checkpoint: Promise<void> | undefined;
                try {
                    await this.dependencies.ftpConnectionManager.execute({
                        authUser,
                        pool: "transfer",
                        transfer: true,
                        onConnectionFailure: onDisconnect,
                        callback: async ({ client }) => {
                            const destination = await client.exists(destinationPath);
                            signal.throwIfAborted();
                            if (mode === "rename" && partial && (await client.exists(sourcePath))) {
                                return;
                            }

                            if (!destination) {
                                ApiError.handle([
                                    {
                                        condition: !(await client.exists(sourcePath)),
                                        message: "No se encontró el origen ni el destino del movimiento",
                                        apiError: ftpMoveFailed
                                    }
                                ]);
                                return;
                            }

                            ApiError.handle([
                                {
                                    condition: destination !== "d" && destination !== "-",
                                    message: "Tipo de archivo no compatible",
                                    apiError: ftpMoveFailed
                                }
                            ]);
                            signal.throwIfAborted();
                            checkpoint = onRestoring({ index });
                            await checkpoint;
                            signal.throwIfAborted();
                            await DefaultFtpService.restoreMovedEntry({
                                client,
                                sourcePath,
                                destinationPath,
                                type: destination === "d" ? dirType : fileType,
                                mode,
                                signal,
                                ownerId: authUser.id
                            });
                        }
                    });
                    await onRestored({ index });
                } catch (error) {
                    if (signal.aborted) {
                        if (checkpoint) {
                            await Promise.allSettled([checkpoint]);
                        }

                        throw error;
                    }

                    failed.push(new Error(`Could not restore ${sourcePath} from ${destinationPath}`, { cause: error }));
                }
            }

            if (failed.length) {
                throw new AggregateError(failed, failed.map(({ message }) => message).join("\n"), { cause: failed[0] });
            }
        } finally {
            release();
        }
    }

    /**
     * Renames an entry
     *
     * @param params.dir Directory path
     * @param params.entry Entry to rename
     * @param params.newName New entry name
     * @param {FtpRenameParams["authUser"]} params.authUser Authenticated user
     * @param [params.onApplying] Checkpoint before renaming the entry
     * @returns Renamed entry
     */
    async rename({ dir, entry, newName, authUser, onApplying }: FtpRenameParams) {
        try {
            let connectionLost = false;
            const sourcePath = path.posix.join(dir, entry.name);
            let destinationPath = await this.getAvailableRemotePath({
                pool: "interactive",
                dir,
                name: newName,
                authUser
            });
            while (
                await this.dependencies.ftpConnectionManager.execute({
                    authUser,
                    pool: "interactive",
                    paths: [sourcePath, destinationPath],
                    treePaths: entry.type === dirType ? [sourcePath, destinationPath] : [],
                    onConnectionFailure: () => {
                        connectionLost = true;
                    },
                    callback: async ({ client }) => {
                        await onApplying?.(destinationPath);
                        if (connectionLost) {
                            return false;
                        }

                        return DefaultFtpService.renameAvailable({ client, sourcePath, destinationPath });
                    }
                })
            ) {
                destinationPath = await this.getAvailableRemotePath({
                    pool: "interactive",
                    dir,
                    name: newName,
                    authUser
                });
            }

            return { ...entry, name: path.posix.basename(destinationPath) };
        } catch (err) {
            throw DefaultFtpService.ftpError({
                message: "Error al renombrar",
                apiError: ftpRenameFailed,
                cause: err,
                context: `User: ${authUser.id}\nDirectory: ${dir}\nSource name: ${entry.name}\nDestination name: ${newName}`
            });
        }
    }

    /**
     * Creates an upload session
     *
     * @param params.dir Directory path
     * @param params.entries Upload entries
     * @param {FtpCreateUploadParams["authUser"]} params.authUser Authenticated user
     * @param [params.onPrepared] Callback receiving resolved upload entries
     * @param [params.onExpired] Callback when the upload expires
     * @returns Upload session
     */
    async createUpload({ dir, entries, authUser, onPrepared, onExpired }: FtpCreateUploadParams) {
        const id = randomUUID();
        const session: FtpUploadState = {
            type: FTP_TRANSFER_TYPE.upload,
            dir,
            id,
            ownerId: authUser.id,
            startedAt: performance.now(),
            entries: new Map(),
            createdDirs: new Set(),
            protectedDirs: [],
            fileLocks: new Map(),
            activeStreams: new Set(),
            activeUploads: new Set(),
            startedRoots: new Set(),
            appliedRoots: new Set(),
            onExpired
        };
        let preparation: Promise<FtpUploadState["lifecycle"]> | undefined;
        let checkpoint: Promise<void> | undefined;
        try {
            session.releaseLocks = await this.dependencies.ftpConnectionManager.lockTransfer({
                authUser,
                paths: [],
                sharedPaths: DefaultFtpService.getParentPaths({ dir }),
                treePaths: []
            });
            const uploadSession = await this.dependencies.ftpConnectionManager.execute({
                authUser,
                pool: "transfer",
                onConnectionFailure: () => {
                    session.connectionLost = true;
                },
                paths: [`\0upload:${dir}`],
                callback: async ({ client }) => {
                    const list: Array<{ name: string }> = (await client.exists(dir)) ? await client.list(dir) : [];
                    DefaultFtpService.ensureUploadActive(session);
                    const roots = new Map<string, string>();
                    const resolvedEntries = entries.map((entry) => {
                        const [root, ...rest] = entry.path.split("/");
                        let name = roots.get(root);
                        if (name === undefined) {
                            name = DefaultFtpService.getAvailableName({ name: root, list });
                            roots.set(root, name);
                            list.push({ name });
                        }

                        return { ...entry, path: path.posix.join(name, ...rest) };
                    });
                    this.transferSessions.set(id, session);
                    preparation = onPrepared?.({ id, entries: resolvedEntries });
                    session.lifecycle = await preparation;
                    DefaultFtpService.ensureUploadActive(session);
                    await DefaultFtpService.trackMissingDirectories({
                        client,
                        remoteDir: dir,
                        directories: session.createdDirs
                    });
                    DefaultFtpService.ensureUploadActive(session);
                    await client.mkdir(dir, true);
                    session.protectedDirs = [
                        ...new Set(
                            resolvedEntries
                                .filter((entry) => entry.type === dirType || entry.path.includes("/"))
                                .map((entry) => path.posix.join(dir, entry.path.split("/")[0]))
                        )
                    ];
                    session.releaseEntryLocks = await this.dependencies.ftpConnectionManager.lockTransfer({
                        authUser,
                        paths: [],
                        sharedPaths: [],
                        treePaths: session.protectedDirs
                    });
                    if (session.connectionLost) {
                        session.releaseEntryLocks();
                        DefaultFtpService.ensureUploadActive(session);
                    }

                    for (const remoteDir of session.protectedDirs) {
                        const root = path.posix.basename(remoteDir);
                        checkpoint = session.lifecycle?.start({ root, destination: remoteDir });
                        await checkpoint;
                        DefaultFtpService.ensureUploadActive(session);
                        session.startedRoots.add(root);
                    }
                    for (const entry of resolvedEntries.filter(({ type }) => type === dirType)) {
                        DefaultFtpService.ensureUploadActive(session);
                        const remoteDir = path.posix.join(dir, entry.path);
                        await DefaultFtpService.trackMissingDirectories({
                            client,
                            remoteDir,
                            directories: session.createdDirs
                        });
                        DefaultFtpService.ensureUploadActive(session);
                        await client.mkdir(remoteDir, true);
                    }

                    const sessionEntries: Array<[string, FtpUploadEntry]> = resolvedEntries.map((entry) => {
                        if (entry.type === dirType) {
                            return [entry.path, { ...entry, type: dirType, uploaded: true }];
                        }

                        return [
                            entry.path,
                            { ...entry, type: fileType, receivedBytes: 0, uploaded: false, uploading: false }
                        ];
                    });
                    session.entries = new Map(sessionEntries);
                    for (const root of session.startedRoots) {
                        if (
                            [...session.entries.values()]
                                .filter((entry) => entry.path.split("/")[0] === root)
                                .every((entry) => entry.uploaded)
                        ) {
                            session.appliedRoots.add(root);
                            checkpoint = session.lifecycle?.applied({ root });
                            await checkpoint;
                            DefaultFtpService.ensureUploadActive(session);
                        }
                    }

                    DefaultFtpService.ensureUploadActive(session);
                    await DefaultFtpService.captureUploadListing({ client, session });
                    const timeout = setTimeout(
                        () => void this.expireTransfer({ id }).catch(DefaultFtpService.logBackgroundFailure),
                        ftpTransferSessionTimeout
                    );
                    timeout.unref();
                    session.timeout = timeout;
                    this.transferSessions.set(id, session);
                    return { id, entries: resolvedEntries };
                }
            });
            return uploadSession;
        } catch (err) {
            if (checkpoint) {
                await Promise.allSettled([checkpoint]);
            }

            if (preparation) {
                await Promise.allSettled([preparation]);
            }

            if (!session.lifecycle) {
                this.transferSessions.delete(id);
                await this.cleanupTransfer({ session });
            }

            throw DefaultFtpService.ftpError({
                message: "Error al preparar la subida",
                apiError: ftpUploadFailed,
                cause: err,
                context: `User: ${authUser.id}\nTransfer: ${id}\nOperation: upload`
            });
        }
    }

    /**
     * Uploads a session entry
     *
     * @param params.id Session identifier
     * @param params.entryPath Entry path
     * @param params.offset Chunk offset
     * @param params.file Uploaded file
     * @param {FtpUploadParams<UploadedFile>["authUser"]} params.authUser Authenticated user
     * @returns Next offset
     */
    async upload({ id, entryPath, offset = 0, file, authUser }: FtpUploadParams<UploadedFile>) {
        ApiError.handle([
            { condition: !file, message: "Debe proporcionar un archivo", status: 400, apiError: ftpFileRequired }
        ]);
        const session = this.getTransferSession({ id, type: FTP_TRANSFER_TYPE.upload, ownerId: authUser.id });
        const sourceEntry = session.entries.get(entryPath);
        const uploadEntry = sourceEntry?.type === fileType ? sourceEntry : undefined;
        ApiError.handle([
            {
                condition: !uploadEntry,
                message: "El archivo no pertenece a la subida",
                status: 400,
                apiError: ftpUploadFailed
            },
            {
                condition: Boolean(uploadEntry?.uploading),
                message: "Ya se está subiendo un fragmento del archivo",
                status: 409,
                apiError: ftpUploadFailed
            },
            {
                condition: Boolean(uploadEntry && offset !== uploadEntry.receivedBytes),
                message: `Offset no válido, se esperaba ${uploadEntry?.receivedBytes}`,
                status: 409,
                apiError: ftpUploadFailed
            }
        ]);
        const entry = uploadEntry!;
        const uploadedFile = file!;
        let destination: ReturnType<SftpClient["createWriteStream"]> | undefined;
        let checkpoint: Promise<void> | undefined;
        const onConnectionFailure = () => {
            session.connectionLost = true;
            uploadedFile.stream.destroy();
            destination?.destroy();
        };
        const upload = Promise.withResolvers<void>();
        session.activeUploads.add(upload.promise);
        entry.uploading = true;
        entry.uploaded = false;
        session.finalListing = undefined;
        session.activeStreams.add(uploadedFile.stream);
        try {
            let remotePath =
                entry.remotePath ??
                (await this.getAvailableRemotePath({
                    pool: "transfer",
                    dir: path.posix.join(session.dir, path.posix.dirname(entryPath)),
                    name: path.posix.basename(entryPath),
                    protectedPath: true,
                    authUser,
                    onConnectionFailure
                }));
            while (true) {
                const protectedByDirectory = session.protectedDirs.some(
                    (dir) => remotePath === dir || remotePath.startsWith(`${dir}/`)
                );
                const releaseFile =
                    !entry.remotePath && !protectedByDirectory
                        ? await this.dependencies.ftpConnectionManager.lockTransfer({
                              authUser,
                              paths: [remotePath],
                              sharedPaths: [],
                              treePaths: []
                          })
                        : undefined;
                if (releaseFile) {
                    session.fileLocks.set(remotePath, releaseFile);
                }

                const result = await this.dependencies.ftpConnectionManager.execute({
                    authUser,
                    pool: "transfer",
                    transfer: true,
                    onConnectionFailure,
                    callback: async ({ client }) => {
                        if (!entry.remotePath) {
                            const root = entryPath.split("/")[0];
                            if (!entryPath.includes("/")) {
                                checkpoint = session.lifecycle?.start({ root, destination: remotePath });
                                await checkpoint;
                                session.startedRoots.add(root);
                            }

                            DefaultFtpService.ensureUploadActive(session);
                            try {
                                await client.put(Buffer.alloc(0), remotePath, {
                                    writeStreamOptions: { flags: "wx" }
                                } as unknown as Parameters<SftpClient["put"]>[2]);
                            } catch (error) {
                                if (await client.exists(remotePath)) {
                                    return { collision: true };
                                }

                                throw error;
                            }

                            entry.remotePath = remotePath;
                        }

                        DefaultFtpService.ensureUploadActive(session);
                        destination = client.createWriteStream(entry.remotePath, { flags: "r+", start: offset });
                        session.activeStreams.add(destination);
                        const counter = DefaultFtpService.createChunkCounter({
                            entry,
                            offset,
                            maxSize: ftpMaxUploadChunkSize
                        });
                        await pipeline(uploadedFile.stream, counter, destination);
                        DefaultFtpService.ensureUploadActive(session);
                        entry.receivedBytes = counter.size;
                        const uploaded = entry.size === undefined || entry.receivedBytes === entry.size;
                        const root = entryPath.split("/")[0];
                        if (
                            uploaded &&
                            !session.appliedRoots.has(root) &&
                            [...session.entries.values()]
                                .filter((item) => item.path.split("/")[0] === root)
                                .every((item) => item === entry || item.uploaded)
                        ) {
                            session.appliedRoots.add(root);
                            checkpoint = session.lifecycle?.applied({ root });
                            await checkpoint;
                            DefaultFtpService.ensureUploadActive(session);
                        }

                        entry.uploaded = uploaded;
                        await DefaultFtpService.captureUploadListing({ client, session });
                        return { nextOffset: entry.receivedBytes };
                    }
                });
                if (result && "nextOffset" in result && result.nextOffset !== undefined) {
                    return { nextOffset: result.nextOffset };
                }

                if (releaseFile) {
                    releaseFile();
                    session.fileLocks.delete(remotePath);
                }

                remotePath = await this.getAvailableRemotePath({
                    pool: "transfer",
                    dir: path.posix.join(session.dir, path.posix.dirname(entryPath)),
                    name: path.posix.basename(entryPath),
                    protectedPath: true,
                    authUser,
                    onConnectionFailure
                });
            }
        } catch (err) {
            if (session.connectionLost && checkpoint) {
                await Promise.allSettled([checkpoint]);
            }

            session.activeUploads.delete(upload.promise);
            upload.resolve();
            const alreadyCancelled = session.cancelled;
            session.cancelled = true;
            clearTimeout(session.timeout);
            throw DefaultFtpService.ftpError({
                message: "Error al subir los datos",
                apiError: ftpUploadFailed,
                cause: err,
                context: `User: ${authUser.id}\nTransfer: ${id}\nPath: ${entryPath}`,
                cancelled: alreadyCancelled
            });
        } finally {
            session.activeUploads.delete(upload.promise);
            upload.resolve();
            entry.uploading = false;
            session.activeStreams.delete(uploadedFile.stream);
            if (destination) {
                session.activeStreams.delete(destination);
            }
        }
    }

    /**
     * Completes an upload session
     *
     * @param params.id Session identifier
     * @param {FtpTransferParams["authUser"]} params.authUser Authenticated user
     * @returns Completion result
     */
    async completeUpload(params: FtpTransferParams): Promise<{ dir: string }>;

    /**
     * Completes an upload and returns its destination callback result
     *
     * @param params.id Session identifier
     * @param {FtpCompleteUploadParams<Result, FtpSourceEntry>["authUser"]} params.authUser Authenticated user
     * @param params.onComplete Completion callback with the saved destination listing
     * @returns Completion callback result
     */
    async completeUpload<Result>(params: FtpCompleteUploadParams<Result, FtpSourceEntry>): Promise<Result>;
    async completeUpload({
        id,
        authUser,
        onComplete = async ({ dir }) => ({ dir })
    }: FtpCompleteUploadInput): Promise<unknown> {
        const session = this.getTransferSession({ id, type: FTP_TRANSFER_TYPE.upload, ownerId: authUser.id });
        const entries = session.finalListing?.entries;
        ApiError.handle([
            {
                condition:
                    !entries ||
                    [...session.entries.values()].some(
                        (entry) => !entry.uploaded || (entry.type === fileType && entry.uploading)
                    ),
                message: "La subida contiene archivos pendientes",
                status: 409,
                apiError: ftpUploadFailed
            }
        ]);
        clearTimeout(session.timeout);
        try {
            const result = await onComplete({ dir: session.dir, entries: entries! });
            this.transferSessions.delete(id);
            const size = DefaultFtpService.transferSize({ session });
            DefaultFtpService.LOGGER.info({
                event: LOG_EVENT.sftpOperationCompleted,
                message: "SFTP transfer completed",
                context: `User: ${authUser.id}\nTransfer: ${id}\nOperation: upload\nSize: ${size} bytes\nDuration: ${performance.now() - session.startedAt} ms`
            });
            return result;
        } finally {
            if (!this.transferSessions.has(id)) {
                this.releaseUploadLocks(session);
            }
        }
    }

    /**
     * Cleans up a failed or cancelled upload
     *
     * @param params.id Session identifier
     * @param {FtpTransferParams["authUser"]} params.authUser Authenticated user
     * @returns Cleanup outcome, recorded received bytes and elapsed time since upload preparation began
     */
    async rollbackUpload({ id, authUser }: FtpTransferParams) {
        const session = this.getTransferSession({ id, type: FTP_TRANSFER_TYPE.upload, ownerId: authUser.id });
        session.cancelled = true;
        clearTimeout(session.timeout);
        this.transferSessions.delete(id);
        const result = await this.cleanupTransfer({ session });
        const sizeBytes = DefaultFtpService.transferSize({ session });
        return { ...result, durationMs: performance.now() - session.startedAt, sizeBytes };
    }

    /**
     * Cancels a transfer session
     *
     * @param params.id Session identifier
     * @param {FtpTransferParams["authUser"]} params.authUser Authenticated user
     */
    async cancelTransfer({ id, authUser }: FtpTransferParams) {
        const session = this.getTransferSession({ id, ownerId: authUser.id });
        const completed =
            session.type === FTP_TRANSFER_TYPE.download && DefaultFtpService.recordDownloadCompletion({ id, session });
        session.cancelled = true;
        clearTimeout(session.timeout);
        this.transferSessions.delete(id);
        await this.cleanupTransfer({ session });
        if (!completed) {
            DefaultFtpService.logTransferCancellation({ id, session, message: "SFTP operation cancelled" });
        }
    }

    /**
     * Creates a download session
     *
     * @param params.dir Directory path
     * @param params.entries Download entries
     * @param {FtpEntriesParams["authUser"]} params.authUser Authenticated user
     * @returns Download session
     */
    async createDownload({ dir, entries, authUser }: FtpEntriesParams) {
        const id = randomUUID();
        const startedAt = performance.now();
        let releaseLocks: Release | undefined;
        try {
            releaseLocks = await this.dependencies.ftpConnectionManager.lockTransfer({
                authUser,
                paths: [],
                sharedPaths: [
                    ...DefaultFtpService.getParentPaths({ dir }),
                    ...entries.map((entry) => path.posix.join(dir, entry.name))
                ],
                treePaths: [],
                sharedTreePaths: entries
                    .filter((entry) => entry.type === dirType)
                    .map((entry) => path.posix.join(dir, entry.name))
            });
            const downloadSession = await this.dependencies.ftpConnectionManager.execute({
                authUser,
                pool: "transfer",
                readOnly: true,
                callback: async ({ client }) => {
                    const resolvedEntries: FtpDownloadManifestEntry[] = [];
                    let totalBytes = 0;
                    for await (const entry of DefaultFtpService.createDownloadEntries({
                        client,
                        remoteDir: dir,
                        entries
                    })) {
                        const resolvedEntry =
                            entry.type === fileType
                                ? { path: entry.name, type: entry.type, size: entry.size }
                                : { path: entry.name, type: entry.type };
                        totalBytes += entry.type === fileType ? entry.size : 0;
                        ApiError.handle([
                            {
                                condition: !Number.isSafeInteger(totalBytes),
                                message: "El tamaño total de la descarga supera el máximo permitido",
                                status: 400,
                                apiError: ftpDownloadFailed
                            }
                        ]);
                        resolvedEntries.push(resolvedEntry);
                    }

                    return { id, totalBytes, entries: resolvedEntries };
                }
            });
            const timeout = setTimeout(
                () => void this.expireTransfer({ id }).catch(DefaultFtpService.logBackgroundFailure),
                ftpTransferSessionTimeout
            );
            timeout.unref();
            const session: FtpDownloadState = {
                type: FTP_TRANSFER_TYPE.download,
                dir,
                ownerId: authUser.id,
                startedAt,
                timeout,
                releaseLocks,
                entries: downloadSession.entries,
                completedEntries: new Set(),
                activeDownloads: new Set()
            };
            this.transferSessions.set(id, session);
            if (!downloadSession.entries.some((entry) => entry.type === fileType)) {
                releaseLocks!();
                session.releaseLocks = undefined;
            }

            return downloadSession;
        } catch (err) {
            releaseLocks?.();
            throw DefaultFtpService.ftpError({
                message: "Error al preparar la descarga",
                apiError: ftpDownloadFailed,
                cause: err,
                context: `User: ${authUser.id}\nTransfer: ${id}\nOperation: download`
            });
        }
    }

    /**
     * Downloads a session entry
     *
     * @param params.id Session identifier
     * @param params.entryPath Entry path
     * @param params.offset Byte offset
     * @param {FtpDownloadParams<FtpDownloadStream>["authUser"]} params.authUser Authenticated user
     * @param params.stream Destination stream
     */
    async download({ id, entryPath, offset = 0, authUser, stream }: FtpDownloadParams<FtpDownloadStream>) {
        const session = this.getTransferSession({ id, type: FTP_TRANSFER_TYPE.download, ownerId: authUser.id });
        const sourceEntry = session.entries.find(
            (entry): entry is FtpDownloadFileEntry => entry.path === entryPath && entry.type === fileType
        );
        ApiError.handle([
            {
                condition: !sourceEntry,
                message: "El archivo no pertenece a la descarga",
                status: 400,
                apiError: ftpDownloadFailed
            },
            {
                condition: Boolean(sourceEntry && offset > sourceEntry.size),
                message: "El offset supera el tamaño del archivo",
                status: 416,
                apiError: ftpDownloadFailed
            }
        ]);
        const entry = sourceEntry!;
        let source: ReturnType<SftpClient["createReadStream"]> | undefined;
        let body: PassThrough | undefined;
        let responseClosed = false;
        let sourceFailed = false;
        const controller = new AbortController();
        const { signal } = controller;
        const onClose = () => {
            responseClosed = !stream.writableFinished;
        };
        const onFinish = () => {
            if (!sourceFailed && !signal.aborted && (!body || body.readableEnded)) {
                session.completedEntries.add(entryPath);
                session.activeDownloads.delete(controller);
            }
        };
        const onSourceError = () => {
            if (!responseClosed) {
                sourceFailed = true;
            }
        };
        const onSourceClose = () => {
            if (!responseClosed && source && !source.readableEnded) {
                sourceFailed = true;
            }
        };
        stream.once("close", onClose);
        session.activeDownloads.add(controller);
        try {
            await this.dependencies.ftpConnectionManager.execute({
                authUser,
                pool: "transfer",
                readOnly: true,
                transfer: true,
                paths: session.releaseLocks ? [] : [path.posix.join(session.dir, entryPath)],
                onConnectionFailure: () => {
                    sourceFailed = true;
                    controller.abort();
                },
                callback: async ({ client }) => {
                    const remotePath = path.posix.join(session.dir, entryPath);
                    let size;
                    try {
                        ({ size } = await client.stat(remotePath));
                    } catch (error) {
                        signal.throwIfAborted();
                        if (error instanceof Error && "code" in error && error.code !== 2 && error.code !== "ENOENT") {
                            throw error;
                        }

                        throw DefaultFtpService.createStaleDownloadError(
                            error,
                            `User: ${authUser.id}\nTransfer: ${id}\nFile: ${entryPath}`
                        );
                    }

                    signal.throwIfAborted();
                    ApiError.handle([
                        {
                            condition: Boolean(session.cancelled),
                            message: "Sesión de transferencia no válida",
                            status: 404,
                            apiError: ftpDownloadFailed
                        }
                    ]);

                    if (size !== entry.size) {
                        throw DefaultFtpService.createStaleDownloadError();
                    }

                    const remainingSize = entry.size - offset;
                    stream.setHeader?.("Content-Length", remainingSize);
                    body = remainingSize ? new PassThrough() : undefined;
                    stream.prependOnceListener("finish", onFinish);
                    if (!body) {
                        stream.end();
                        await finished(stream, { readable: false, cleanup: true, signal });
                        return;
                    }

                    source = client.createReadStream(remotePath, { start: offset, end: entry.size - 1 });
                    source.once("error", onSourceError);
                    source.once("close", onSourceClose);
                    body.pipe(stream);
                    try {
                        await Promise.all([
                            pipeline(
                                source,
                                DefaultFtpService.createSizeValidator({ expectedSize: remainingSize }),
                                body,
                                {
                                    signal
                                }
                            ),
                            finished(stream, { readable: false, cleanup: true, signal })
                        ]);
                    } finally {
                        body.unpipe(stream);
                        controller.abort();
                    }
                }
            });
        } catch (err) {
            const alreadyCancelled = session.cancelled;
            const clientCancelled =
                responseClosed &&
                !sourceFailed &&
                err instanceof Error &&
                "code" in err &&
                err.code === "ERR_STREAM_PREMATURE_CLOSE";
            session.cancelled = true;
            clearTimeout(session.timeout);
            this.transferSessions.delete(id);
            await this.cleanupTransfer({ session });
            if (stream.headersSent !== false) {
                stream.destroy();
            }

            if (err instanceof ApiError && err.code === ftpDownloadStale) {
                throw err;
            }

            if (clientCancelled && !alreadyCancelled) {
                DefaultFtpService.logTransferCancellation({
                    id,
                    session,
                    message: "SFTP operation cancelled by client"
                });
            }

            throw DefaultFtpService.ftpError({
                message: "Error al descargar",
                apiError: ftpDownloadFailed,
                cause: err,
                context: `User: ${authUser.id}\nTransfer: ${id}\nPath: ${entryPath}`,
                cancelled: alreadyCancelled || clientCancelled
            });
        } finally {
            if (source) {
                source.off("error", onSourceError);
                source.off("close", onSourceClose);
            }

            stream.off("close", onClose);
            stream.off("finish", onFinish);
            session.activeDownloads.delete(controller);
            if (
                !session.activeDownloads.size &&
                this.transferSessions.get(id) === session &&
                DefaultFtpService.recordDownloadCompletion({ id, session })
            ) {
                session.releaseLocks?.();
                session.releaseLocks = undefined;
            }
        }
    }

    /**
     * Deletes entries from a directory
     *
     * @param params.dir Directory path
     * @param params.entries Entries to delete
     * @param {FtpDeleteParams<FtpSourceEntry>["authUser"]} params.authUser Authenticated user
     * @param [params.operationId] Identifier of the operation holding a reservation
     * @param [params.onEntry] Entry callback
     * @param [params.onStart] Callback before deleting an entry
     * @param [params.onApplied] Callback after deleting an entry
     * @param [params.onConnectionFailure] Callback when the connection closes
     * @param [params.recovery] Whether to resume an interrupted deletion
     * @param [params.recursive] Whether to delete directory contents
     * @param [params.onComplete] Completion callback with a listing on the current connection
     */
    async delete({
        dir,
        entries,
        authUser,
        operationId,
        onEntry,
        onStart,
        onApplied,
        onConnectionFailure,
        recovery,
        recursive = true,
        onComplete
    }: FtpDeleteParams<FtpSourceEntry>) {
        let connectionLost = false;
        let persisting: Promise<void> | undefined;
        try {
            return await this.dependencies.ftpConnectionManager.execute({
                authUser,
                operationId,
                pool: "transfer",
                onConnectionFailure:
                    onConnectionFailure || recovery
                        ? () => {
                              connectionLost = true;
                              onConnectionFailure?.();
                          }
                        : undefined,
                paths: entries.map((entry) => path.posix.join(dir, entry.name)),
                sharedPaths: DefaultFtpService.getParentPaths({ dir }),
                treePaths: entries
                    .filter((entry) => recursive && (recovery || ("type" in entry && entry.type === dirType)))
                    .map((entry) => path.posix.join(dir, entry.name)),
                callback: async ({ client }) => {
                    for (const entry of entries) {
                        const remotePath = `${dir}/${entry.name}`;
                        persisting = onStart?.(entry);
                        await persisting;
                        if (connectionLost) {
                            return;
                        }

                        let target: FtpEntry | undefined;
                        if ("type" in entry) {
                            target = entry;
                        } else {
                            const type = await client.exists(remotePath);
                            if (type) {
                                ApiError.handle([
                                    {
                                        condition: type !== "d" && type !== "-",
                                        message: "Tipo de archivo no compatible",
                                        apiError: ftpDeleteFailed
                                    }
                                ]);
                                target = { name: entry.name, type: type === "d" ? dirType : fileType };
                            }
                        }

                        if (connectionLost) {
                            return;
                        }

                        if (target) {
                            await DefaultFtpService.deleteEntry({ client, remotePath, type: target.type, recursive });
                            if (connectionLost) {
                                return;
                            }

                            await onEntry?.(target);
                        }

                        if (connectionLost) {
                            return;
                        }

                        persisting = onApplied?.(entry);
                        await persisting;
                        if (connectionLost) {
                            return;
                        }
                    }

                    await onComplete?.({ list: (dir) => client.list(dir) });
                }
            });
        } catch (err) {
            if (connectionLost && persisting) {
                await Promise.allSettled([persisting]);
            }

            if (connectionLost || recovery) {
                throw err;
            }

            throw DefaultFtpService.ftpError({
                message: "Error al borrar",
                apiError: ftpDeleteFailed,
                cause: err,
                context: `User: ${authUser.id}\nDirectory: ${dir}`
            });
        }
    }

    private async rollbackMove({
        authUser,
        moved
    }: {
        authUser: FtpSessionUser;
        moved: FtpMoveRollbackItem[];
    }): Promise<void> {
        for (const { sourcePath, destinationPath, type, copied } of [...moved].reverse()) {
            try {
                await this.dependencies.ftpConnectionManager.execute({
                    authUser,
                    pool: "transfer",
                    transfer: copied,
                    callback: ({ client }) => {
                        return DefaultFtpService.restoreMovedEntry({
                            client,
                            sourcePath,
                            destinationPath,
                            type,
                            mode: copied ? "delete" : "rename",
                            ownerId: authUser.id
                        });
                    }
                });
            } catch (error) {
                DefaultFtpService.LOGGER.warn({
                    event: backgroundFailed,
                    message: "SFTP move rollback failed",
                    context: `User: ${authUser.id}\nSource: ${sourcePath}\nDestination: ${destinationPath}`,
                    error
                });
            }
        }
    }

    private static async restoreMovedEntry({
        client,
        sourcePath,
        destinationPath,
        type,
        mode,
        ownerId,
        signal
    }: FtpRestoreMovedEntryParams): Promise<void> {
        if (mode === "rename") {
            if (await client.exists(sourcePath)) {
                throw new Error("The original path is already occupied");
            }

            signal?.throwIfAborted();
            await client.rename(destinationPath, sourcePath);
            return;
        }

        const createdFiles: string[] = [];
        const createdDirs: string[] = [];
        try {
            await DefaultFtpService.restoreCopiedEntry({
                client,
                sourcePath: destinationPath,
                destinationPath: sourcePath,
                type,
                createdFiles,
                createdDirs,
                signal,
                repairPartial: Boolean(signal)
            });
        } catch (error) {
            if (!signal?.aborted) {
                await DefaultFtpService.cleanupCopiedEntries({ client, ownerId, createdFiles, createdDirs });
            }

            throw error;
        }

        signal?.throwIfAborted();
        await DefaultFtpService.deleteEntry({ client, remotePath: destinationPath, type });
    }

    private static async restoreCopiedEntry(params: FtpRestoreCopiedEntryParams): Promise<void> {
        const { client, sourcePath, destinationPath, type, signal, repairPartial } = params;
        signal?.throwIfAborted();
        const existing = await client.exists(destinationPath);
        if (!existing) {
            await DefaultFtpService.copyEntry(params);
            return;
        }

        if (type === fileType && existing === "-") {
            if (repairPartial) {
                const [copied, original] = await Promise.all([client.stat(sourcePath), client.stat(destinationPath)]);
                signal?.throwIfAborted();
                if (copied.size !== original.size) {
                    await client.delete(destinationPath);
                    await DefaultFtpService.copyEntry(params);
                }
            }

            return;
        }

        if (type !== dirType || existing !== "d") {
            throw new Error("The original path has an incompatible type");
        }

        for (const entry of await client.list(sourcePath)) {
            if (entry.type !== "d" && entry.type !== "-") {
                throw new Error("Unsupported SFTP entry type");
            }

            await DefaultFtpService.restoreCopiedEntry({
                ...params,
                sourcePath: path.posix.join(sourcePath, entry.name),
                destinationPath: path.posix.join(destinationPath, entry.name),
                type: entry.type === "d" ? dirType : fileType
            });
        }
    }

    private async createThumbnail({
        client,
        remotePath,
        size,
        id,
        signal,
        batchId
    }: FtpThumbnailParams): Promise<Buffer | null> {
        signal.throwIfAborted();
        if (!size) {
            return null;
        }

        const timeout = setTimeout(() => this.mediaSessions.delete(id), ftpMediaSessionTimeout);
        this.mediaSessions.set(id, {
            size,
            signal,
            createReadStream: ({ start, end }) => client.createReadStream(remotePath, { start, end })
        });
        try {
            const response = await fetch(`${thumbnailGeneratorUrl}/thumbnail/${id}`, {
                method: "POST",
                headers: batchId ? { "X-Thumbnail-Batch-Id": batchId } : undefined,
                signal: AbortSignal.any([signal, AbortSignal.timeout(ftpMediaSessionTimeout)])
            });
            if (!response.ok) {
                if (response.status >= 500) {
                    DefaultFtpService.LOGGER.warn({
                        event: backgroundFailed,
                        message: "Thumbnail service request failed",
                        context: `Request: ${id}\nBatch: ${batchId}\nHTTP status: ${response.status}`
                    });
                }

                return null;
            }

            return DefaultFtpService.readResponseBuffer(response, ftpMaxThumbnailSize);
        } finally {
            clearTimeout(timeout);
            this.mediaSessions.delete(id);
        }
    }

    private static async readResponseBuffer(response: Response, maxSize: number): Promise<Buffer> {
        const contentLength = Number(response.headers.get("content-length"));
        ApiError.handle([
            {
                condition: contentLength > maxSize,
                message: "La miniatura supera el tamaño permitido",
                status: 413,
                apiError: ftpThumbnailTooLarge
            }
        ]);

        const chunks = [];
        let size = 0;
        if (!response.body) {
            throw new TypeError("La respuesta no contiene datos");
        }

        for await (const chunk of response.body) {
            size += chunk.length;
            ApiError.handle([
                {
                    condition: size > maxSize,
                    message: "La miniatura supera el tamaño permitido",
                    status: 413,
                    apiError: ftpThumbnailTooLarge
                }
            ]);

            chunks.push(chunk);
        }

        return Buffer.concat(chunks, size);
    }

    private static async *createDownloadEntries({
        client,
        remoteDir,
        entries,
        relativeDir = "."
    }: FtpDownloadEntriesParams): AsyncGenerator<FtpDownloadEntry> {
        for (const entry of entries) {
            const name = path.posix.join(relativeDir, entry.name);
            const remotePath = path.posix.join(remoteDir, entry.name);
            const type = ["d", dirType].includes(entry.type) ? dirType : fileType;
            if (type === fileType) {
                const { size } = await client.stat(remotePath);
                ApiError.handle([
                    {
                        condition: !Number.isSafeInteger(size) || size < 0,
                        message: "El tamaño del archivo no es válido",
                        status: 400,
                        apiError: ftpDownloadFailed
                    }
                ]);
                yield { name, type, remotePath, size };
                continue;
            }

            yield { name, type, remotePath };
            yield* DefaultFtpService.createDownloadEntries({
                client,
                remoteDir: remotePath,
                entries: await client.list(remotePath),
                relativeDir: name
            });
        }
    }

    private static getRange({ source, size }: FtpRangeParams): FtpRange {
        const range = source?.match(/^bytes=(\d*)-(\d*)$/);
        if (!range) {
            return { start: 0, end: size - 1, partial: false };
        }

        if (!range[1]) {
            const length = Math.min(Number(range[2]), size);
            return { start: size - length, end: size - 1, partial: true };
        }

        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        return { start, end, partial: true };
    }

    private static getAvailableName({ name, list }: FtpAvailableNameParams): string {
        if (!list.some(({ name: currentName }) => currentName === name)) {
            return name;
        }

        const extension = path.posix.extname(name);
        const baseName = path.posix.basename(name, extension).replace(/ \(\d+\)$/, "");
        let copy = 1;
        while (list.some(({ name: currentName }) => currentName === `${baseName} (${copy})${extension}`)) {
            copy += 1;
        }

        return `${baseName} (${copy})${extension}`;
    }

    private static async captureUploadListing({ client, session }: FtpUploadListingParams): Promise<void> {
        if (!session.finalListing && [...session.entries.values()].every(({ uploaded }) => uploaded)) {
            const listing: NonNullable<FtpUploadState["finalListing"]> = {};
            session.finalListing = listing;
            listing.entries = await client.list(session.dir);
            DefaultFtpService.ensureUploadActive(session);
        }
    }

    private static createChunkCounter({ entry, offset, maxSize }: FtpChunkCounterParams): FtpChunkCounter {
        let chunkSize = 0;
        const counter = Object.assign(
            new Transform({
                transform(chunk, encoding, callback) {
                    chunkSize += chunk.length;
                    const receivedBytes = offset + chunkSize;
                    if (maxSize > 0 && chunkSize > maxSize) {
                        callback(
                            new ApiError({
                                message: "El fragmento supera el tamaño permitido",
                                status: 413,
                                apiError: ftpUploadChunkTooLarge
                            })
                        );
                        return;
                    }

                    if (entry.size !== undefined && receivedBytes > entry.size) {
                        callback(
                            new ApiError({
                                message: "El archivo supera el tamaño declarado",
                                status: 413,
                                apiError: ftpUploadSizeExceeded
                            })
                        );
                        return;
                    }

                    counter.size = receivedBytes;
                    callback(null, chunk);
                }
            }),
            { size: offset }
        );
        return counter;
    }

    private static createSizeValidator({ expectedSize }: FtpSizeValidatorParams): Transform {
        let size = 0;
        return new Transform({
            transform(chunk, encoding, callback) {
                size += chunk.length;
                callback(size > expectedSize ? DefaultFtpService.createStaleDownloadError() : null, chunk);
            },
            flush(callback) {
                callback(size === expectedSize ? null : DefaultFtpService.createStaleDownloadError());
            }
        });
    }

    private static createStaleDownloadError(cause?: unknown, context?: string): ApiError {
        if (cause !== undefined && !(cause instanceof ApiError)) {
            DefaultFtpService.LOGGER.error({
                event: LOG_EVENT.sftpOperationFailed,
                message: "Failed to check download file",
                context,
                error: cause
            });
        }

        return new ApiError({
            message: "El archivo ha cambiado desde que se creó la sesión",
            status: 409,
            apiError: ftpDownloadStale,
            cause
        });
    }

    private getTransferSession(
        params: FtpTransferLookup & { type: (typeof FTP_TRANSFER_TYPE)["upload"] }
    ): FtpUploadState;
    private getTransferSession(
        params: FtpTransferLookup & { type: (typeof FTP_TRANSFER_TYPE)["download"] }
    ): FtpDownloadState;
    private getTransferSession(params: FtpTransferLookup): FtpTransferState;
    private getTransferSession({ id, type, ownerId }: FtpTransferLookup): FtpTransferState {
        const session = this.transferSessions.get(id);
        ApiError.handle([
            {
                condition: !session || session.ownerId !== ownerId || Boolean(type && session.type !== type),
                message: "Sesión de transferencia no válida",
                status: 404,
                apiError: type === FTP_TRANSFER_TYPE.download ? ftpDownloadFailed : ftpUploadFailed
            }
        ]);
        return session!;
    }

    private static recordDownloadCompletion({ id, session }: FtpDownloadCompletionParams): boolean {
        if (session.completionLogged) {
            return true;
        }

        const files = session.entries.filter((entry) => entry.type === fileType);
        if (!files.length || !files.every(({ path }) => session.completedEntries.has(path))) {
            return false;
        }

        session.completionLogged = true;
        const size = DefaultFtpService.transferSize({ session });
        DefaultFtpService.LOGGER.info({
            event: LOG_EVENT.sftpOperationCompleted,
            message: "SFTP transfer completed",
            context: `User: ${session.ownerId}\nTransfer: ${id}\nOperation: download\nSize: ${size} bytes\nDuration: ${performance.now() - session.startedAt} ms`
        });
        return true;
    }

    private static transferSize({ session }: Required<FtpTransferCleanupParams>): number {
        return [...session.entries.values()].reduce((total, entry) => {
            if (entry.type !== fileType) {
                return total;
            }

            return total + ("receivedBytes" in entry ? entry.receivedBytes : entry.size);
        }, 0);
    }

    private static logTransferCancellation({ id, session, message }: FtpTransferCancellationLog): void {
        const size = DefaultFtpService.transferSize({ session });
        const sizeLabel = session.type === FTP_TRANSFER_TYPE.download ? "Total size" : "Received size";
        DefaultFtpService.LOGGER.info({
            event: LOG_EVENT.sftpOperationCancelled,
            message,
            context: `User: ${session.ownerId}\nTransfer: ${id}\nOperation: ${session.type.toLowerCase()}\n${sizeLabel}: ${size} bytes\nDuration: ${performance.now() - session.startedAt} ms`
        });
    }

    private async expireTransfer({ id }: Pick<FtpTransferParams, "id">): Promise<void> {
        const session = this.transferSessions.get(id);
        if (session?.type === FTP_TRANSFER_TYPE.upload && session.onExpired) {
            await session.onExpired({ id });
            return;
        }

        if (session) {
            session.cancelled = true;
        }

        this.transferSessions.delete(id);
        await this.cleanupTransfer({ session });
        if (
            session &&
            (session.type === FTP_TRANSFER_TYPE.upload || !DefaultFtpService.recordDownloadCompletion({ id, session }))
        ) {
            DefaultFtpService.logTransferCancellation({ id, session, message: "SFTP transfer expired" });
        }
    }

    private static logBackgroundFailure(error: unknown): void {
        DefaultFtpService.LOGGER.error({
            event: backgroundFailed,
            message: "SFTP transfer expiration failed",
            error
        });
    }

    private async getAvailableRemotePath({
        dir,
        pool,
        name,
        reservedNames = [],
        protectedPath = false,
        authUser,
        onConnectionFailure
    }: FtpAvailablePathParams): Promise<string> {
        const result = await this.dependencies.ftpConnectionManager.execute({
            authUser,
            pool,
            onConnectionFailure,
            readOnly: true,
            sharedPaths: protectedPath ? [] : [dir],
            callback: async ({ client }) => {
                const list = await client.list(dir);
                const resources = [...list, ...reservedNames.map((reservedName) => ({ name: reservedName }))];
                return path.posix.join(dir, DefaultFtpService.getAvailableName({ name, list: resources }));
            }
        });
        return result;
    }

    private static getParentPaths({ dir }: Pick<FtpDirectoryParams, "dir">): string[] {
        const paths = [];
        let current = path.posix.normalize(dir);
        while (true) {
            paths.push(current);
            const parent = path.posix.dirname(current);
            if (parent === current) {
                return paths;
            }

            current = parent;
        }
    }

    private static async copyEntry({
        client,
        sourcePath,
        destinationPath,
        type,
        createdFiles,
        createdDirs,
        onCreated,
        signal
    }: FtpCopyEntryParams): Promise<void> {
        signal?.throwIfAborted();
        if (type === fileType) {
            await client.put(Buffer.alloc(0), destinationPath, {
                writeStreamOptions: { flags: "wx" }
            } as unknown as Parameters<SftpClient["put"]>[2]);
            createdFiles?.push(destinationPath);
            onCreated?.();
            signal?.throwIfAborted();
            await pipeline(
                client.createReadStream(sourcePath),
                client.createWriteStream(destinationPath, { flags: "r+" }),
                { signal }
            );
            return;
        }

        const result = await client.mkdir(destinationPath, false);
        if (result.endsWith(" already exists")) {
            throw new Error("The destination directory already exists");
        }

        createdDirs?.push(destinationPath);
        onCreated?.();
        signal?.throwIfAborted();
        for (const entry of await client.list(sourcePath)) {
            if (entry.type !== "d" && entry.type !== "-") {
                throw new Error("Unsupported SFTP entry type");
            }

            await DefaultFtpService.copyEntry({
                client,
                sourcePath: path.posix.join(sourcePath, entry.name),
                destinationPath: path.posix.join(destinationPath, entry.name),
                type: entry.type === "d" ? dirType : fileType,
                createdFiles,
                createdDirs,
                signal
            });
        }
    }

    private static async deleteEntry({
        client,
        remotePath,
        type,
        recursive = true
    }: FtpDeleteEntryParams): Promise<void> {
        if (type === dirType) {
            await client.rmdir(remotePath, recursive);
            return;
        }

        await client.delete(remotePath);
    }

    private static async cleanupCopiedEntries({
        client,
        ownerId,
        createdFiles,
        createdDirs
    }: FtpCopyCleanupParams): Promise<void> {
        for (const remotePath of createdFiles.toReversed()) {
            try {
                await client.delete(remotePath);
            } catch (error) {
                DefaultFtpService.LOGGER.warn({
                    event: backgroundFailed,
                    message: "SFTP copy cleanup failed",
                    context: `User: ${ownerId}\nPath: ${remotePath}`,
                    error
                });
            }
        }

        for (const remotePath of createdDirs.toReversed()) {
            try {
                await client.rmdir(remotePath, false);
            } catch (error) {
                DefaultFtpService.LOGGER.warn({
                    event: backgroundFailed,
                    message: "SFTP copy cleanup failed",
                    context: `User: ${ownerId}\nPath: ${remotePath}`,
                    error
                });
            }
        }
    }

    private static async renameAvailable({
        client,
        sourcePath,
        destinationPath,
        onFailure
    }: FtpRenameAvailableParams): Promise<boolean> {
        try {
            await client.rename(sourcePath, destinationPath);
            return false;
        } catch (error) {
            const failedAt = Date.now();
            if (await client.exists(destinationPath)) {
                return true;
            }

            onFailure?.(failedAt);
            throw error;
        }
    }

    private async cleanupTransfer({
        session
    }: FtpTransferCleanupParams): Promise<Pick<FtpUploadRollbackResult, "failed" | "connectionLost">> {
        if (!session) {
            return { failed: false, connectionLost: false };
        }

        if (session.type === FTP_TRANSFER_TYPE.download) {
            for (const controller of session.activeDownloads) {
                controller.abort();
            }

            session.releaseLocks?.();
            return { failed: false, connectionLost: false };
        }

        for (const stream of session.activeStreams) {
            stream.destroy();
        }

        await Promise.all(session.activeUploads);
        if (!session.lifecycle && !session.createdDirs.size && !session.entries.size) {
            session.releaseEntryLocks?.();
            session.releaseLocks?.();
            return { failed: false, connectionLost: Boolean(session.connectionLost) };
        }

        let failed = false;
        try {
            if (session.connectionLost) {
                return { failed: false, connectionLost: true };
            }

            for (const root of session.startedRoots) {
                try {
                    await session.lifecycle?.restoring({ root });
                } catch (error) {
                    failed = true;
                    DefaultFtpService.LOGGER.warn({
                        event: backgroundFailed,
                        message: "Failed to record SFTP upload cleanup",
                        context: `User: ${session.ownerId}\nItem: ${root}`,
                        error
                    });
                }
            }

            const authUser = { id: session.ownerId };
            const parents = DefaultFtpService.getParentPaths({ dir: session.dir });
            const createdParents = parents.filter((directory) => session.createdDirs.has(directory));
            const createdDirs = new Set([...session.createdDirs].filter((directory) => !parents.includes(directory)));
            const targets = new Map<string, FtpEntry[]>();
            const addTarget = (remotePath: string, type: FtpEntry["type"]): void => {
                const dir = path.posix.dirname(remotePath);
                if (DefaultFtpService.getParentPaths({ dir }).some((parent) => createdDirs.has(parent))) {
                    return;
                }

                const entries = targets.get(dir) ?? [];
                entries.push({ name: path.posix.basename(remotePath), type });
                targets.set(dir, entries);
            };
            for (const entry of session.entries.values()) {
                if (entry.type === fileType && entry.remotePath) {
                    addTarget(entry.remotePath, entry.type);
                }
            }

            for (const directory of createdDirs) {
                addTarget(directory, dirType);
            }

            if (session.releaseLocks) {
                this.dependencies.ftpConnectionManager.holdTransfer({
                    authUser,
                    operationId: session.id,
                    paths: [...session.fileLocks.keys()],
                    treePaths: session.releaseEntryLocks ? session.protectedDirs : [],
                    sharedPaths: parents,
                    release: () => this.releaseUploadLocks(session)
                });
            }

            const remove: (params: FtpDeleteParams<FtpSourceEntry>) => Promise<void> = async (params) => {
                if (session.connectionLost) {
                    return;
                }

                try {
                    await this.delete({
                        ...params,
                        onConnectionFailure: () => {
                            session.connectionLost = true;
                        }
                    });
                } catch (error) {
                    failed = true;
                    if (session.connectionLost) {
                        DefaultFtpService.LOGGER.warn({
                            event: backgroundFailed,
                            message: "SFTP upload cleanup connection closed",
                            context: `User: ${session.ownerId}\nDirectory: ${params.dir}`,
                            error
                        });
                    }
                }
            };
            for (const [dir, entries] of targets) {
                await remove({ dir, entries, authUser, operationId: session.id });
            }

            if (!failed && !session.connectionLost) {
                for (const root of session.startedRoots) {
                    await session.lifecycle?.restored({ root });
                }
            }

            if (createdParents.length) {
                this.dependencies.ftpConnectionManager.releaseReservation({ authUser, operationId: session.id });
                for (const remotePath of createdParents) {
                    await remove({
                        dir: path.posix.dirname(remotePath),
                        entries: [{ name: path.posix.basename(remotePath), type: dirType }],
                        authUser,
                        recursive: false
                    });
                }
            }
        } catch (error) {
            failed = true;
            DefaultFtpService.LOGGER.warn({
                event: backgroundFailed,
                message: "SFTP upload cleanup failed",
                context: `User: ${session.ownerId}`,
                error
            });
        } finally {
            this.dependencies.ftpConnectionManager.releaseReservation({
                authUser: { id: session.ownerId },
                operationId: session.id
            });
            this.releaseUploadLocks(session);
        }

        return { failed, connectionLost: Boolean(session.connectionLost) };
    }

    private static ensureUploadActive({ cancelled, connectionLost }: FtpUploadState): void {
        ApiError.handle([
            {
                condition: Boolean(cancelled || connectionLost),
                message: "La subida se ha interrumpido",
                apiError: ftpUploadFailed
            }
        ]);
    }

    private releaseUploadLocks(session: FtpUploadState): void {
        session.fileLocks.forEach((release) => release());
        session.fileLocks.clear();
        session.releaseEntryLocks?.();
        session.releaseEntryLocks = undefined;
        session.releaseLocks?.();
        session.releaseLocks = undefined;
    }

    private static async trackMissingDirectories({
        client,
        remoteDir,
        directories
    }: FtpMissingDirectoriesParams): Promise<void> {
        let currentDir = remoteDir;
        while (![".", "/"].includes(currentDir) && !(await client.exists(currentDir))) {
            directories.add(currentDir);
            currentDir = path.posix.dirname(currentDir);
        }
    }

    private static ftpError({
        message,
        apiError,
        cause,
        context,
        cancelled
    }: Pick<ApiErrorOptions, "message" | "apiError" | "cause"> & { context?: string; cancelled?: boolean }): ApiError {
        const isApiError = cause instanceof ApiError;
        if (isApiError && cause.code === ftpQueuePersistenceFailed) {
            return cause;
        }

        const disconnected = isApiError && cause.code === ftpPoolRestoreFailed;
        const cancelledStream =
            cancelled &&
            cause instanceof Error &&
            "code" in cause &&
            (cause.code === "ERR_STREAM_PREMATURE_CLOSE" || cause.code === "ABORT_ERR");
        if (!cancelledStream && (!isApiError || (disconnected && !cancelled))) {
            DefaultFtpService.LOGGER.error({
                event: LOG_EVENT.sftpOperationFailed,
                message: "SFTP operation failed",
                context: `Error code: ${apiError}${context ? `\n${context}` : ""}`,
                error: cause
            });
        }

        if (disconnected && apiError !== ftpThumbnailFailed) {
            return cause;
        }

        return new ApiError({ message, apiError, cause });
    }
}
