import { AsyncLocalStorage } from "node:async_hooks";
import type { ServerResponse } from "node:http";
import type { UploadedFile } from "../../types/middlewares/middlewares.js";
import type { FtpDownloadStream } from "../../types/ftp/default-ftp-service.js";
import type FtpFacade from "../ftp-facade.js";
import type { FtpOperationCreate, FtpOperationCreated } from "../../types/ftp-operations/ftp-operations-facade.js";
import type { FtpOperationStatusesUpdate } from "../../types/ftp-operations/ftp-operations-model.js";
import type { FtpEntrySource } from "../../types/ftp/ftp-mapper.js";
import type {
    FtpMediaParams,
    FtpDirectoryParams,
    FtpDeleteParams,
    FtpCopyPlan,
    FtpEntry,
    FtpEntriesParams,
    FtpMovePending,
    FtpOwnerParams,
    FtpUploadSession
} from "../../types/ftp/ftp-service.js";
import type {
    FtpFacadeCreateUploadParams,
    FtpFacadeDirectoryParams,
    FtpFacadeDownloadParams,
    FtpFacadeEntriesParams,
    FtpFacadeMakeDirParams,
    FtpFacadeMoveParams,
    FtpDirectoryResponse,
    FtpMoveResponse,
    FtpFacadeRenameParams,
    FtpFacadeTransferParams,
    FtpFacadeUploadParams,
    FtpThumbnailParams
} from "../../types/ftp/ftp-facade.js";
import type {
    FtpFacadeDependencies,
    FtpOperationPreparation,
    FtpPreparedOperation,
    FtpRollbackUploadParams,
    FtpRecoverOperationParams,
    FtpPendingRecoveryParams,
    FtpCopyTrackingParams,
    FtpCopyTrackingCallbacks,
    FtpOperationCleanupParams,
    FtpRollbackTargetCleanup,
    FtpCompoundMove,
    FtpMoveDirectoryRefresh,
    FtpMoveDirectoryNotification,
    FtpMoveExecution,
    FtpMoveEntryLookup,
    FtpOperationFailure,
    FtpTrackedItemStatusUpdate,
    FtpTrackedOperationItems,
    FtpMoveItemTracking,
    FtpMoveRollback,
    FtpNotificationParams,
    FtpThumbnailFetchParams,
    FtpThumbnailJob,
    FtpThumbnailJobParams,
    FtpThumbnailQueueParams,
    FtpThumbnailRetryParams,
    FtpThumbnailSyncParams,
    FtpWatchDirectoryParams,
    FtpRunQueued,
    FtpQueuedRequest,
    FtpQueuedMoveParams,
    FtpQueuedDestination,
    FtpQueuedEntries,
    FtpQueuedItems,
    FtpFacadeDirectoryList
} from "../../types/ftp/default-ftp-facade.js";
import path from "node:path";
import { createHash } from "node:crypto";
import {
    FILE_TYPE,
    SOCKET_ENTITY,
    FTP_OPERATION_TYPE,
    FTP_OPERATION_STATUS,
    FTP_OPERATION_ITEM_STATUS
} from "../../config/constants.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import ApiError from "../../utils/error/api-error.js";
import SftpErrors from "../../utils/error/sftp-errors.js";
import Logger from "../../utils/logger/logger.js";
import { PATH_SCHEMA } from "../../schemas/common/dir-schema.js";
import ENV from "../../config/environment.js";
import FTP_QUEUE_CONTEXT from "../../utils/connection/ftp/manager/ftp-queue-context.js";

const { sftpOperationCompleted, backgroundFailed } = LOG_EVENT;
const { ftpQueuePersistenceFailed } = API_ERROR;

const { dir: directoryType } = FILE_TYPE;
const { ftpDirectoryCheckTimeout } = ENV;

/**
 * Default FTP facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultFtpFacade<Transaction = unknown> implements FtpFacade<
    ServerResponse,
    FtpDownloadStream,
    UploadedFile,
    Buffer
> {
    private static readonly LOGGER = Logger.getLogger(DefaultFtpFacade);
    private static readonly HASH_ALGORITHM = "sha256";
    private static readonly INTERRUPTED_OPERATIONS = new Set<string>([
        API_ERROR.ftpCopyInterrupted,
        API_ERROR.ftpMoveInterrupted,
        API_ERROR.ftpDeleteInterrupted,
        API_ERROR.ftpMkdirInterrupted,
        API_ERROR.ftpRenameInterrupted
    ]);
    private readonly thumbnailJobs = new Map<string, Map<string, FtpThumbnailJob>>();
    private readonly watchedDirectories = new Set<string>();
    private readonly activeUploads = new Map<string, string>();
    private readonly activeMoves = new Map<string, Promise<void>>();
    private readonly activeCopies = new Map<string, Promise<void>>();
    private readonly activeDeletes = new Map<string, Promise<void>>();
    private readonly uploadOperations = new Map<string, { id: string; ownerId: string }>();
    private readonly uploadRollbacks = new Map<string, Promise<void>>();
    private readonly completingUploads = new Set<string>();
    private readonly queuedRequest = new AsyncLocalStorage<FtpQueuedRequest>();
    private readonly activeQueued = new Map<string, FtpQueuedRequest>();
    private readonly recoveries = new Map<string, Promise<void>>();
    private readonly queueWrites = new Map<string, Promise<void>>();

    constructor(private readonly dependencies: FtpFacadeDependencies<Transaction>) {}

    /**
     * Returns FTP directory content
     *
     * @param params.dir Directory path
     * @param {FtpFacadeDirectoryParams["authUser"]} params.authUser Authenticated user
     * @returns Directory entries and hash
     */
    async dir({ dir, authUser }: FtpFacadeDirectoryParams) {
        return this.listDirectory({ dir, authUser });
    }

    /**
     * Streams a temporary media resource
     *
     * @param params.id Media session identifier
     * @param params.range Requested byte range
     * @param params.method HTTP method
     * @param params.stream Destination stream
     */
    async streamMedia({ id, range, method, stream }: FtpMediaParams<ServerResponse>) {
        await this.dependencies.ftpService.streamMedia({ id, range, method, stream });
    }

    /**
     * Returns a cached thumbnail
     *
     * @param params.dir Directory path
     * @param params.name File name
     * @param {FtpThumbnailParams["authUser"]} params.authUser Authenticated user
     * @returns Thumbnail or null
     */
    async getThumbnail({ dir, name, authUser }: FtpThumbnailParams) {
        let bufferMap = this.dependencies.memoryCache.get(authUser.id, dir);
        if (!bufferMap) {
            await this.listDirectory({ dir, authUser, pool: "thumbnail" });
            bufferMap = this.dependencies.memoryCache.get(authUser.id, dir);
        }

        const thumbnail = bufferMap?.get(name);
        const thumbnailJobs = this.thumbnailJobs.get(DefaultFtpFacade.getDirectoryKey(authUser.id, dir));
        ApiError.handle([
            {
                condition: thumbnail === undefined && Boolean(thumbnailJobs?.has(name)),
                message: "La miniatura se está generando",
                status: 404,
                apiError: API_ERROR.ftpThumbnailPending
            }
        ]);
        return thumbnail ?? null;
    }

    /**
     * Creates a directory
     *
     * @param params.dir Parent directory
     * @param params.name Directory name
     * @param {FtpFacadeMakeDirParams["authUser"]} params.authUser Authenticated user
     * @returns Updated directory
     */
    async makeDir({ dir, name, authUser }: FtpFacadeMakeDirParams) {
        await this.runQueued({
            authUser,
            type: FTP_OPERATION_TYPE.mkdir,
            items: [{ source_path: null, destination_path: path.posix.join(dir, name) }],
            execute: () => {
                return this.dependencies.ftpService.makeDir({
                    dir,
                    name,
                    authUser,
                    onApplying: (destinationPath) => this.checkpointMutation({ destination_path: destinationPath })
                });
            }
        });
        return this.refreshDirectory({ dir, authUser });
    }

    /**
     * Copies FTP entries
     *
     * @param params.dir Source directory
     * @param params.entries Entries to copy
     * @param params.destination Destination directory
     * @param {FtpFacadeMoveParams["authUser"]} params.authUser Authenticated user
     * @returns Updated destination directory
     */
    async copy({ dir, entries, destination, authUser }: FtpFacadeMoveParams) {
        return this.runQueued({
            authUser,
            type: FTP_OPERATION_TYPE.copy,
            items: DefaultFtpFacade.queueEntries({ dir, entries, destination }),
            execute: () => this.copyFromDirectory({ dir, entries, destination, authUser })
        });
    }

    private async copyFromDirectory({
        dir,
        entries,
        destination,
        authUser
    }: FtpQueuedMoveParams): Promise<FtpDirectoryResponse> {
        const started = performance.now();
        const finished = Promise.withResolvers<void>();
        let activeId: string | undefined;
        let operation: FtpOperationCreated | undefined;
        let tracking: FtpCopyTrackingCallbacks | undefined;
        let result!: FtpDirectoryResponse;
        try {
            await this.dependencies.ftpService.copy({
                dir,
                entries,
                destination,
                authUser,
                onPrepared: async ({ plans }) => {
                    operation = await this.prepareOperation({
                        plans,
                        authUser,
                        type: FTP_OPERATION_TYPE.copy,
                        onPrepared: (created) => {
                            tracking = this.trackCopy({ id: created.id, items: created.items, authUser });
                            activeId = created.id;
                            this.activeCopies.set(activeId, finished.promise);
                        }
                    });
                },
                onStart: async (entry) => {
                    await this.activateOperation();
                    await tracking?.onStart(entry);
                },
                onApplied: async (entry) => tracking?.onApplied(entry),
                onFailure: async (failure) => {
                    if (operation && tracking) {
                        return tracking.onFailure(failure);
                    }

                    const queued = failure.connectionLost ? await this.getQueuedOperation() : undefined;
                    throw DefaultFtpFacade.operationError({
                        operation: "copy",
                        error: failure.error,
                        connectionLost: failure.connectionLost,
                        ownerId: authUser.id,
                        id: queued?.id
                    });
                },
                onComplete: async ({ list, onConnectionFailure }) => {
                    result = await this.listDirectory({
                        dir: destination,
                        authUser,
                        pool: "transfer",
                        list,
                        onConnectionFailure
                    });
                    if (operation) {
                        await this.dependencies.ftpOperationsFacade.updateStatus({
                            id: operation.id,
                            status: FTP_OPERATION_STATUS.completed
                        });
                    }
                }
            });
            this.notify({ authUser, dir: destination, version: result.hash });
            if (operation) {
                this.retryDestinationThumbnails({ authUser, items: operation.items });
            }

            if (!this.queuedRequest.getStore()?.recovering) {
                DefaultFtpFacade.LOGGER.info({
                    event: sftpOperationCompleted,
                    message: "SFTP operation completed",
                    context: `User: ${authUser.id}\nOperation: copy${activeId ? `\nOperation ID: ${activeId}` : ""}\nDuration: ${performance.now() - started} ms`
                });
            }

            return result;
        } catch (error) {
            this.clearDirectoryCache(authUser.id, destination);
            throw error;
        } finally {
            if (activeId) {
                this.activeCopies.delete(activeId);
            }

            finished.resolve();
        }
    }

    /**
     * Moves FTP entries
     *
     * @param params.dir Source directory
     * @param params.entries Entries to move
     * @param params.destination Destination directory
     * @param {FtpFacadeMoveParams["authUser"]} params.authUser Authenticated user
     * @returns Updated source and destination directories
     */
    async move({ dir, entries, destination, authUser }: FtpFacadeMoveParams) {
        return this.runQueued({
            authUser,
            type: FTP_OPERATION_TYPE.move,
            items: DefaultFtpFacade.queueEntries({ dir, entries, destination }),
            execute: () => this.moveFromDirectory({ dir, entries, destination, authUser })
        });
    }

    private async moveFromDirectory({
        dir,
        entries,
        destination,
        authUser
    }: FtpQueuedMoveParams): Promise<FtpMoveResponse> {
        const started = performance.now();
        let result!: FtpMoveResponse;
        const movedDirectories: { source: string; destination: string }[] = [];
        try {
            await this.executeMove({
                dir,
                destination,
                entries,
                authUser,
                onEntry: async ({ name, type }, newName) => {
                    if (type === directoryType) {
                        const source = path.posix.join(dir, name);
                        const target = path.posix.join(destination, newName);
                        movedDirectories.push({ source, destination: target });
                        await this.moveCachedDirectory(authUser.id, source, target);
                    }
                },
                onComplete: async ({ list, onConnectionFailure }) => {
                    result = await this.listMoveDirectories({
                        dir,
                        destination,
                        authUser,
                        list,
                        onConnectionFailure
                    });
                }
            });
            this.notifyMoveDirectories({ dir, destination, authUser, result });
            if (!this.queuedRequest.getStore()?.recovering) {
                DefaultFtpFacade.LOGGER.info({
                    event: sftpOperationCompleted,
                    message: "SFTP operation completed",
                    context: `User: ${authUser.id}\nOperation: move\nDuration: ${performance.now() - started} ms`
                });
            }

            return result;
        } catch (error) {
            this.clearDirectoryCache(authUser.id, dir);
            this.clearDirectoryCache(authUser.id, destination);
            for (const { source, destination } of movedDirectories) {
                this.clearDirectoryCache(authUser.id, source);
                this.clearDirectoryCache(authUser.id, destination);
            }

            throw error;
        }
    }

    /**
     * Renames an FTP entry
     *
     * @param params.dir Directory path
     * @param params.entry Entry to rename
     * @param params.newName New entry name
     * @param {FtpFacadeRenameParams["authUser"]} params.authUser Authenticated user
     * @returns Updated directory
     */
    async rename({ dir, entry, newName, authUser }: FtpFacadeRenameParams) {
        const renamedEntry = await this.runQueued({
            authUser,
            type: FTP_OPERATION_TYPE.rename,
            items: [{ source_path: path.posix.join(dir, entry.name), destination_path: path.posix.join(dir, newName) }],
            execute: () => {
                return this.dependencies.ftpService.rename({
                    dir,
                    entry,
                    newName,
                    authUser,
                    onApplying: (destinationPath) => this.checkpointMutation({ destination_path: destinationPath })
                });
            }
        });
        if (entry.type === directoryType) {
            await this.moveCachedDirectory(
                authUser.id,
                path.posix.join(dir, entry.name),
                path.posix.join(dir, renamedEntry.name)
            );
        }

        return this.refreshDirectory({ dir, authUser });
    }

    /**
     * Creates an upload session
     *
     * @param params.dir Directory path
     * @param params.entries Upload entries
     * @param {FtpFacadeCreateUploadParams["authUser"]} params.authUser Authenticated user
     * @returns Upload session
     */
    async createUpload({ dir, entries, authUser }: FtpFacadeCreateUploadParams) {
        const [first, ...rest] = new Set(entries.map(({ path: entryPath }) => entryPath.split("/")[0]));
        const toItem = (name: string) => ({ source_path: null, destination_path: path.posix.join(dir, name) });
        return this.runQueued({
            authUser,
            type: FTP_OPERATION_TYPE.upload,
            items: first ? [toItem(first), ...rest.map(toItem)] : undefined,
            execute: () => this.prepareUpload({ dir, entries, authUser })
        });
    }

    private async prepareUpload({ dir, entries, authUser }: FtpFacadeCreateUploadParams): Promise<FtpUploadSession> {
        let uploadId: string | undefined;
        try {
            const upload = await this.dependencies.ftpService.createUpload({
                dir,
                entries,
                authUser,
                onExpired: async ({ id }) => {
                    await this.rollbackUpload({ id, authUser, cancelled: true });
                },
                onPrepared: async ({ id, entries: resolved }) => {
                    uploadId = id;
                    const roots = [...new Set(resolved.map(({ path: entryPath }) => entryPath.split("/")[0]))];
                    const [first, ...rest] = roots;
                    ApiError.handle([
                        {
                            condition: !first,
                            message: "La subida no contiene elementos",
                            apiError: API_ERROR.ftpUploadFailed
                        }
                    ]);
                    const toItem = (name: string) => {
                        return {
                            source_path: null,
                            destination_path: path.posix.join(dir, name)
                        };
                    };
                    const operation = await this.dependencies.tx((clientTx) => {
                        return this.startOperation({
                            clientTx,
                            operation: { user_id: authUser.id, type: FTP_OPERATION_TYPE.upload },
                            items: [toItem(first!), ...rest.map(toItem)]
                        });
                    });
                    this.activeUploads.set(operation.id, id);
                    this.uploadOperations.set(id, { id: operation.id, ownerId: authUser.id });
                    const items = new Map(
                        operation.items.map((item) => [path.posix.basename(item.destination_path!), item.id])
                    );
                    const getItemId = (root: string): string => {
                        const id = items.get(root);
                        ApiError.handle([
                            {
                                condition: !id,
                                message: "No se encontró el elemento de la subida",
                                apiError: API_ERROR.ftpUploadFailed
                            }
                        ]);
                        return id!;
                    };
                    return {
                        start: async ({ root, destination }) => {
                            const id = getItemId(root);
                            await this.dependencies.ftpOperationsFacade.updateItemDestination({
                                id,
                                destination_path: destination,
                                status: FTP_OPERATION_ITEM_STATUS.applying
                            });
                        },
                        applied: async ({ root }) => {
                            await this.dependencies.ftpOperationsFacade.updateItemStatus({
                                id: getItemId(root),
                                status: FTP_OPERATION_ITEM_STATUS.applied
                            });
                        },
                        restoring: async ({ root }) => {
                            await this.dependencies.ftpOperationsFacade.updateItemStatus({
                                id: getItemId(root),
                                status: FTP_OPERATION_ITEM_STATUS.restoring
                            });
                        },
                        restored: async ({ root }) => {
                            await this.dependencies.ftpOperationsFacade.updateItemStatus({
                                id: getItemId(root),
                                status: FTP_OPERATION_ITEM_STATUS.restored
                            });
                        }
                    };
                }
            });

            return upload;
        } catch (error) {
            if (uploadId) {
                await this.rollbackUpload({ id: uploadId, authUser, cancelled: false });
            }

            throw error;
        }
    }

    /**
     * Uploads a session entry
     *
     * @param params.id Session identifier
     * @param params.entryPath Entry path
     * @param params.offset Chunk offset
     * @param params.file Uploaded file
     * @param {FtpFacadeUploadParams<UploadedFile>["authUser"]} params.authUser Authenticated user
     * @returns Next offset
     */
    async uploadEntry({ id, entryPath, offset, file, authUser }: FtpFacadeUploadParams<UploadedFile>) {
        try {
            return await this.dependencies.ftpService.upload({ id, entryPath, offset, file, authUser });
        } catch (error) {
            if (!(error instanceof ApiError) || error.status >= 500) {
                await this.rollbackUpload({ id, authUser, cancelled: false });
            }

            throw error;
        }
    }

    /**
     * Completes an upload session
     *
     * @param params.id Session identifier
     * @param {FtpFacadeTransferParams["authUser"]} params.authUser Authenticated user
     * @returns Updated directory
     */
    async completeUpload({ id, authUser }: FtpFacadeTransferParams) {
        let completing = false;
        try {
            return await this.dependencies.ftpService.completeUpload<FtpDirectoryResponse>({
                id,
                authUser,
                onComplete: async ({ dir, onConnectionFailure }) => {
                    ApiError.handle([
                        {
                            condition: this.completingUploads.has(id) || this.uploadRollbacks.has(id),
                            message: "La subida ya está finalizando",
                            status: 409,
                            apiError: API_ERROR.ftpUploadFailed
                        }
                    ]);
                    completing = true;
                    this.completingUploads.add(id);
                    const result = await this.listDirectory({ dir, authUser, pool: "transfer", onConnectionFailure });
                    const operation = this.uploadOperations.get(id);
                    if (operation && operation.ownerId === authUser.id) {
                        await this.dependencies.ftpOperationsFacade.updateStatus({
                            id: operation.id,
                            status: FTP_OPERATION_STATUS.completed
                        });
                    }

                    this.notify({ authUser, dir, version: result.hash });
                    return result;
                }
            });
        } catch (error) {
            if (completing) {
                await this.rollbackUpload({ id, authUser, cancelled: false });
            }

            throw error;
        } finally {
            if (completing) {
                this.completingUploads.delete(id);
            }

            if (completing && !this.uploadRollbacks.has(id)) {
                const operation = this.uploadOperations.get(id);
                if (operation?.ownerId === authUser.id) {
                    this.activeUploads.delete(operation.id);
                    this.uploadOperations.delete(id);
                }
            }
        }
    }

    /**
     * Cancels a transfer session
     *
     * @param params.id Session identifier
     * @param {FtpFacadeTransferParams["authUser"]} params.authUser Authenticated user
     */
    async cancelTransfer({ id, authUser }: FtpFacadeTransferParams) {
        const operation = this.uploadOperations.get(id);
        if (operation?.ownerId === authUser.id) {
            ApiError.handle([
                {
                    condition: this.completingUploads.has(id),
                    message: "La subida ya está finalizando",
                    status: 409,
                    apiError: API_ERROR.ftpUploadFailed
                }
            ]);
            await this.rollbackUpload({ id, authUser, cancelled: true });
            return;
        }

        await this.dependencies.ftpService.cancelTransfer({ id, authUser });
    }

    /**
     * Creates a download session
     *
     * @param params.dir Directory path
     * @param params.entries Download entries
     * @param {FtpFacadeEntriesParams["authUser"]} params.authUser Authenticated user
     * @returns Download session
     */
    async createDownload({ dir, entries, authUser }: FtpFacadeEntriesParams) {
        return this.dependencies.ftpService.createDownload({ dir, entries, authUser });
    }

    /**
     * Downloads a session entry
     *
     * @param params.id Session identifier
     * @param params.entryPath Entry path
     * @param params.offset Byte offset
     * @param {FtpFacadeDownloadParams<FtpDownloadStream>["authUser"]} params.authUser Authenticated user
     * @param params.stream Destination stream
     */
    async downloadEntry({ id, entryPath, offset, authUser, stream }: FtpFacadeDownloadParams<FtpDownloadStream>) {
        await this.dependencies.ftpService.download({ id, entryPath, offset, authUser, stream });
    }

    /**
     * Deletes FTP entries
     *
     * @param params.dir Directory path
     * @param params.entries Entries to delete
     * @param {FtpFacadeEntriesParams["authUser"]} params.authUser Authenticated user
     * @returns Updated directory
     */
    async delete({ dir, entries, authUser }: FtpFacadeEntriesParams) {
        return this.runQueued({
            authUser,
            type: FTP_OPERATION_TYPE.delete,
            items: DefaultFtpFacade.queueEntries({ dir, entries }),
            execute: () => this.deleteFromDirectory({ dir, entries, authUser })
        });
    }

    private async deleteFromDirectory({ dir, entries, authUser }: FtpEntriesParams): Promise<FtpDirectoryResponse> {
        const started = performance.now();
        const items = DefaultFtpFacade.queueEntries({ dir, entries });
        ApiError.handle([
            { condition: !items, message: "No hay elementos para borrar", apiError: API_ERROR.ftpDeleteFailed }
        ]);
        const finished = Promise.withResolvers<void>();
        let operation: FtpOperationCreated | undefined;
        let callbacks: ReturnType<DefaultFtpFacade<Transaction>["deleteItemCallbacks"]> | undefined;

        let connectionLost = false;
        let deleted = false;
        let result!: FtpDirectoryResponse;
        try {
            await this.dependencies.ftpService.delete({
                dir,
                entries,
                authUser,
                onConnectionFailure: () => {
                    if (!deleted) {
                        connectionLost = true;
                    }
                },
                onStart: async (entry) => {
                    if (!callbacks) {
                        operation = await this.dependencies.tx(async (clientTx) => {
                            const created = await this.startOperation({
                                clientTx,
                                operation: { user_id: authUser.id, type: FTP_OPERATION_TYPE.delete },
                                items
                            });
                            this.activeDeletes.set(created.id, finished.promise);
                            return created;
                        });
                        callbacks = this.deleteItemCallbacks({ dir, authUser, items: operation.items });
                    }

                    await callbacks.onStart(entry);
                },
                onEntry: async (entry) => callbacks?.onEntry(entry),
                onApplied: async (entry) => callbacks?.onApplied(entry),
                onComplete: async ({ list }) => {
                    deleted = true;
                    if (operation) {
                        await this.dependencies.ftpOperationsFacade.updateStatus({
                            id: operation.id,
                            status: FTP_OPERATION_STATUS.completed
                        });
                    }

                    this.clearDirectoryCache(authUser.id, dir);
                    result = await this.refreshDirectory({ dir, authUser, list });
                }
            });
            if (!this.queuedRequest.getStore()?.recovering) {
                DefaultFtpFacade.LOGGER.info({
                    event: sftpOperationCompleted,
                    message: "SFTP operation completed",
                    context: `User: ${authUser.id}\nOperation: delete\nOperation ID: ${operation?.id}\nDuration: ${performance.now() - started} ms`
                });
            }

            return result;
        } catch (error) {
            this.clearDirectoryCache(authUser.id, dir);
            if (deleted) {
                throw error;
            }

            if (connectionLost) {
                const id = operation?.id ?? (await this.getQueuedOperation())?.id;
                DefaultFtpFacade.LOGGER.error({
                    event: LOG_EVENT.sftpOperationFailed,
                    message: "SFTP delete connection closed",
                    context: `User: ${authUser.id}${id ? `\nOperation: ${id}` : ""}`,
                    error
                });
                throw SftpErrors.disconnected({
                    interruptionCode: id ? API_ERROR.ftpDeleteInterrupted : undefined,
                    cause: error
                });
            }

            if (operation) {
                await this.recordOperationFailure({ id: operation.id, ownerId: authUser.id });
            }

            throw error;
        } finally {
            if (operation) {
                this.activeDeletes.delete(operation.id);
            }

            finished.resolve();
        }
    }

    /**
     * Recovers pending and queued operations after the user's pools become available
     *
     * @param params.ownerId User identifier
     */
    async recoverOperations({ ownerId }: FtpOwnerParams): Promise<void> {
        const previous = this.recoveries.get(ownerId) ?? Promise.resolve();
        const recovery = previous
            .catch(() => {})
            .then(async () => {
                await this.resumePending({ ownerId });
                await this.resumeQueue({ ownerId });
            });
        this.recoveries.set(ownerId, recovery);
        try {
            await recovery;
        } finally {
            if (this.recoveries.get(ownerId) === recovery) {
                this.recoveries.delete(ownerId);
            }
        }
    }

    private async resumePending({ ownerId }: FtpOwnerParams): Promise<void> {
        const { pending, rollingBack } = FTP_OPERATION_STATUS;
        try {
            const operations = await this.dependencies.ftpOperationsFacade.getAll({
                userId: ownerId,
                statuses: [pending, rollingBack]
            });
            const roots = Map.groupBy(
                operations.filter(({ parent_id }) => parent_id === null),
                ({ type }) => type
            );
            const { copy, move, delete: deletion, upload } = FTP_OPERATION_TYPE;
            await Promise.all(
                [copy, move, deletion, upload].map((type) => {
                    return this.resumeOperations({ ownerId, type, operations: roots.get(type) ?? [] });
                })
            );
        } catch (error) {
            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "SFTP pending operations could not be loaded",
                context: `User: ${ownerId}`,
                error
            });
        }
    }

    private async resumeOperations({ ownerId, type, operations }: FtpPendingRecoveryParams): Promise<void> {
        const { ftpOperationsFacade } = this.dependencies;
        const { copy, move, delete: deletion, upload } = FTP_OPERATION_TYPE;
        const { pending, rollingBack } = FTP_OPERATION_STATUS;
        const active = { [copy]: this.activeCopies, [move]: this.activeMoves, [deletion]: this.activeDeletes };
        const authUser = { id: ownerId };
        for (const { id } of operations) {
            try {
                if (type === upload) {
                    const sessionId = this.activeUploads.get(id);
                    if (sessionId) {
                        const rollback = this.uploadRollbacks.get(sessionId);
                        if (!rollback) {
                            continue;
                        }

                        await rollback;
                    }
                } else {
                    await active[type].get(id);
                }

                const operation = await ftpOperationsFacade.getById({ id });
                if (!operation || (operation.status !== pending && operation.status !== rollingBack)) {
                    continue;
                }

                switch (type) {
                    case copy:
                        await this.recoverCopy({ operation, authUser });
                        break;
                    case move:
                        await this.recoverMove({ operation, authUser });
                        break;
                    case deletion:
                        if (operation.status === pending) {
                            await this.recoverDelete({ operation, authUser });
                        }

                        break;
                    case upload:
                        if (!this.activeUploads.has(id)) {
                            await this.recoverUpload({ operation, authUser });
                        }

                        break;
                }
            } catch (error) {
                DefaultFtpFacade.LOGGER.warn({
                    event: backgroundFailed,
                    message: "SFTP operation recovery could not be started",
                    context: `User: ${ownerId}\nOperation: ${id}\nType: ${type}`,
                    error
                });
            }
        }
    }

    private static queueEntries({ dir, entries: [first, ...rest], destination }: FtpQueuedEntries): FtpQueuedItems {
        if (!first) {
            return undefined;
        }

        const toItem = ({ name }: FtpEntry) => {
            return {
                source_path: path.posix.join(dir, name),
                destination_path: destination === undefined ? null : path.posix.join(destination, name)
            };
        };
        return [toItem(first), ...rest.map(toItem)];
    }

    private async runQueued<Result>({
        authUser,
        type,
        items,
        execute,
        recovering
    }: FtpRunQueued<Result>): Promise<Result> {
        const { ftpOperationsFacade, tx } = this.dependencies;
        const finished = Promise.withResolvers<void>();
        const request: FtpQueuedRequest = {
            active: true,
            connectionLost: false,
            started: false,
            recovering: Boolean(recovering),
            finished: finished.promise,
            checkpoint: recovering ? Promise.resolve(recovering) : undefined
        };
        let id = recovering?.id;
        if (id) {
            this.activeQueued.set(id, request);
        }

        const onWait = () => {
            if (!request.active || request.started) {
                return undefined;
            }

            if (request.checkpoint) {
                return request.checkpoint.then(() => {});
            }

            const previous = this.queueWrites.get(authUser.id) ?? Promise.resolve();
            const persist = () => {
                return tx(async (clientTx) => {
                    const prepared = request.prepared;
                    if (prepared) {
                        id = prepared.id;
                        this.activeQueued.set(id, request);
                        await ftpOperationsFacade.updateStatusInTransaction({
                            clientTx,
                            id,
                            status: FTP_OPERATION_STATUS.queued
                        });
                        return prepared;
                    }

                    const queued = await ftpOperationsFacade.create({
                        clientTx,
                        operation: { user_id: authUser.id, type, queued: true },
                        items
                    });
                    id = queued.id;
                    this.activeQueued.set(id, request);
                    if (type !== FTP_OPERATION_TYPE.upload) {
                        return queued;
                    }

                    const byDestination = new Map(queued.items.map((item) => [item.destination_path, item]));
                    const ordered = (items ?? []).map(({ destination_path }) => {
                        const item = byDestination.get(destination_path);
                        ApiError.handle([
                            {
                                condition: !item,
                                message: "No se encontró el elemento de la subida en cola",
                                apiError: API_ERROR.ftpUploadFailed
                            }
                        ]);
                        return item!;
                    });
                    return { ...queued, items: ordered };
                });
            };
            const checkpoint = previous.then(() => {
                return ftpOperationsFacade.persistQueued({ userId: authUser.id, type, persist });
            });
            request.checkpoint = checkpoint;
            const settled = checkpoint.then(
                () => {},
                () => {}
            );
            this.queueWrites.set(authUser.id, settled);
            void settled.then(() => {
                if (this.queueWrites.get(authUser.id) === settled) {
                    this.queueWrites.delete(authUser.id);
                }
            });
            return checkpoint.then(() => {});
        };
        let executed = false;
        try {
            const result = await FTP_QUEUE_CONTEXT.run(
                {
                    onWait,
                    onDisconnect: () => {
                        request.connectionLost = true;
                    }
                },
                () => this.queuedRequest.run(request, execute)
            );
            executed = true;
            if (id && !request.prepared) {
                const completeId = id;
                const shouldMarkItem =
                    request.mutation !== undefined ||
                    recovering?.items[0]?.status === FTP_OPERATION_ITEM_STATUS.applying;
                const item = shouldMarkItem ? (await request.checkpoint)?.items[0] : undefined;
                if (item) {
                    await tx(async (clientTx) => {
                        await ftpOperationsFacade.updateItemStatus({
                            clientTx,
                            id: item.id,
                            status: FTP_OPERATION_ITEM_STATUS.applied
                        });
                        await ftpOperationsFacade.updateStatusInTransaction({
                            clientTx,
                            id: completeId,
                            status: FTP_OPERATION_STATUS.completed
                        });
                    });
                } else {
                    await ftpOperationsFacade.updateStatus({ id: completeId, status: FTP_OPERATION_STATUS.completed });
                }
            }

            return result;
        } catch (error) {
            if (error instanceof ApiError && error.code === ftpQueuePersistenceFailed) {
                throw new ApiError({ message: "Error inesperado" });
            }

            const queued = await request.checkpoint?.catch(() => undefined);
            await request.mutation?.catch(() => {});
            if (queued && !executed && !request.prepared && !request.connectionLost) {
                await ftpOperationsFacade.updateStatus({ id: queued.id, status: FTP_OPERATION_STATUS.failed });
            }

            if (
                queued &&
                request.connectionLost &&
                (type === FTP_OPERATION_TYPE.mkdir || type === FTP_OPERATION_TYPE.rename)
            ) {
                throw SftpErrors.disconnected({
                    interruptionCode:
                        type === FTP_OPERATION_TYPE.mkdir
                            ? API_ERROR.ftpMkdirInterrupted
                            : API_ERROR.ftpRenameInterrupted,
                    cause: error
                });
            }

            throw error;
        } finally {
            request.active = false;
            finished.resolve();
            if (id) {
                this.activeQueued.delete(id);
            }
        }
    }

    private async getQueuedOperation(): Promise<FtpOperationCreated | undefined> {
        return this.queuedRequest.getStore()?.checkpoint?.catch(() => undefined);
    }

    /**
     * Creates ordered item tracking before the operation transaction commits
     *
     * @param params.plans Planned source and destination paths
     * @param params.authUser Authenticated user
     * @param params.type Operation type
     * @param params.onPrepared Registers the active operation before commit
     * @returns Created operation with ordered items
     */
    private async prepareOperation({
        plans: [first, ...rest],
        authUser,
        type,
        onPrepared
    }: FtpOperationPreparation): Promise<FtpPreparedOperation> {
        const apiError = type === FTP_OPERATION_TYPE.copy ? API_ERROR.ftpCopyFailed : API_ERROR.ftpMoveFailed;
        ApiError.handle([{ condition: !first, message: "No hay elementos para la operación", apiError }]);
        const toItem = ({ sourcePath, destinationPath }: FtpOperationPreparation["plans"][number]) => {
            return { source_path: sourcePath, destination_path: destinationPath };
        };
        const requested: NonNullable<FtpOperationCreate<Transaction>["items"]> = [toItem(first!), ...rest.map(toItem)];
        return this.dependencies.tx(async (clientTx) => {
            const created = await this.startOperation({
                clientTx,
                operation: { user_id: authUser.id, type },
                items: requested
            });
            const byDestination = new Map(created.items.map((item) => [item.destination_path, item]));
            const items = requested.map(({ destination_path }) => {
                const item = byDestination.get(destination_path);
                ApiError.handle([
                    { condition: !item, message: "No se encontró el elemento de la operación", apiError }
                ]);
                return { ...item!, operation_id: created.id, status: FTP_OPERATION_ITEM_STATUS.pending };
            });
            const prepared = { ...created, items };
            onPrepared(prepared);
            return prepared;
        });
    }

    private async startOperation(params: FtpOperationCreate<Transaction>): Promise<FtpOperationCreated> {
        const { ftpOperationsFacade } = this.dependencies;
        const request = this.queuedRequest.getStore();
        if (!request) {
            return ftpOperationsFacade.create(params);
        }

        const queued = await request.checkpoint;
        const items = params.items ?? [];
        if (!queued) {
            request.prepared = await ftpOperationsFacade.create(params);
            request.started =
                params.operation.type !== FTP_OPERATION_TYPE.copy && params.operation.type !== FTP_OPERATION_TYPE.move;
            return request.prepared;
        }

        const bySource = Map.groupBy(queued.items, ({ source_path }) => source_path);
        const ordered = await Promise.all(
            items.map(async ({ source_path, destination_path }) => {
                const item = bySource.get(source_path)?.shift();
                ApiError.handle([
                    {
                        condition: !item,
                        message: "No se encontró el elemento de la operación en cola",
                        apiError: API_ERROR.internalError
                    }
                ]);
                if (item!.destination_path !== destination_path && destination_path !== null) {
                    await ftpOperationsFacade.updateItemDestination({
                        id: item!.id,
                        destination_path,
                        clientTx: params.clientTx
                    });
                }

                return { ...item!, destination_path };
            })
        );
        if (params.operation.type !== FTP_OPERATION_TYPE.copy && params.operation.type !== FTP_OPERATION_TYPE.move) {
            await ftpOperationsFacade.updateStatusInTransaction({
                clientTx: params.clientTx,
                id: queued.id,
                status: FTP_OPERATION_STATUS.pending
            });
            request.started = true;
        }

        request.prepared = { ...queued, items: ordered };
        return request.prepared;
    }

    private async activateOperation(): Promise<void> {
        const request = this.queuedRequest.getStore();
        if (!request || request.started) {
            return;
        }

        const queued = await request.checkpoint;
        if (queued) {
            await this.dependencies.ftpOperationsFacade.updateStatus({
                id: queued.id,
                status: FTP_OPERATION_STATUS.pending
            });
        }

        request.started = true;
    }

    private async checkpointMutation({ destination_path }: FtpQueuedDestination): Promise<void> {
        const request = this.queuedRequest.getStore();
        const queued = await request?.checkpoint;
        const item = queued?.items[0];
        if (request && item) {
            request.mutation = this.dependencies.ftpOperationsFacade.updateItemDestination({
                id: item.id,
                destination_path,
                status: FTP_OPERATION_ITEM_STATUS.applying
            });
            await request.mutation;
        }
    }

    private async resumeQueue({ ownerId }: FtpOwnerParams): Promise<void> {
        const { ftpOperationsFacade } = this.dependencies;
        const queued = await ftpOperationsFacade.getAll({
            userId: ownerId,
            statuses: [FTP_OPERATION_STATUS.queued],
            orderBy: "queue_position"
        });
        for (const { id } of queued) {
            const active = this.activeQueued.get(id);
            if (active) {
                if (!active.connectionLost) {
                    continue;
                }

                await active.finished;
            }

            const operation = await ftpOperationsFacade.getById({ id });
            if (operation?.status !== FTP_OPERATION_STATUS.queued || this.activeQueued.has(id)) {
                continue;
            }

            const { type } = operation;
            if (type === FTP_OPERATION_TYPE.upload || type === FTP_OPERATION_TYPE.list) {
                await ftpOperationsFacade.updateStatus({ id, status: FTP_OPERATION_STATUS.failed });
                continue;
            }

            const started = performance.now();
            try {
                const authUser = { id: ownerId };
                const changedDirectory = await this.runQueued({
                    authUser,
                    type,
                    recovering: operation,
                    execute: () => this.replayQueued({ operation, authUser })
                });
                DefaultFtpFacade.LOGGER.info({
                    event: LOG_EVENT.sftpRecoveryCompleted,
                    message: "Queued SFTP operation recovered",
                    context: `User: ${ownerId}\nOperation: ${id}\nType: ${type}\nDuration: ${performance.now() - started} ms`
                });
                if (changedDirectory !== null) {
                    await this.refreshDirectory({ dir: changedDirectory, authUser });
                }
            } catch (error) {
                const interrupted =
                    error instanceof ApiError && DefaultFtpFacade.INTERRUPTED_OPERATIONS.has(error.code);
                if (!(error instanceof ApiError)) {
                    DefaultFtpFacade.LOGGER.error({
                        event: backgroundFailed,
                        message: "Queued SFTP operation recovery failed",
                        context: `User: ${ownerId}\nOperation: ${id}\nType: ${type}`,
                        error
                    });
                }

                const current = await ftpOperationsFacade.getById({ id });
                if (interrupted || current?.status === FTP_OPERATION_STATUS.queued) {
                    break;
                }
            }
        }
    }

    private async replayQueued({
        operation: { type, items },
        authUser
    }: FtpRecoverOperationParams): Promise<string | null> {
        const { ftpService, ftpMapper } = this.dependencies;
        const [first] = items;
        ApiError.handle([
            {
                condition: !first,
                message: "La operación en cola no contiene elementos",
                apiError: API_ERROR.internalError
            }
        ]);
        if (type === FTP_OPERATION_TYPE.mkdir || type === FTP_OPERATION_TYPE.rename) {
            const destination = PATH_SCHEMA.parse(first.destination_path);
            const dir = path.posix.dirname(destination);
            const name = path.posix.basename(destination);
            const listed = ftpMapper.entriesFromSource(await ftpService.dir({ dir, authUser }));
            const target = listed.find((entry) => entry.name === name);
            const applied = first.status === FTP_OPERATION_ITEM_STATUS.applied;
            const applying = first.status === FTP_OPERATION_ITEM_STATUS.applying;
            const onApplying = (destinationPath: string) => {
                return this.checkpointMutation({ destination_path: destinationPath });
            };
            if (type === FTP_OPERATION_TYPE.mkdir) {
                if (!applied && !(applying && target?.type === directoryType)) {
                    await ftpService.makeDir({ dir, name, authUser, onApplying });
                }
            } else {
                const source = PATH_SCHEMA.parse(first.source_path);
                const entry = listed.find(({ name }) => name === path.posix.basename(source));
                if (applied || (!entry && applying && target)) {
                    this.clearDirectoryCache(authUser.id, source);
                } else {
                    ApiError.handle([
                        {
                            condition: !entry,
                            message: "No se encontró el origen de la operación en cola",
                            apiError: API_ERROR.ftpRenameFailed
                        }
                    ]);
                    await ftpService.rename({ dir, entry: entry!, newName: name, authUser, onApplying });
                }
            }

            this.clearDirectoryCache(authUser.id, dir);
            return dir;
        }

        const dir = path.posix.dirname(PATH_SCHEMA.parse(first.source_path));
        const entries = await this.moveEntries({ dir, authUser, items });
        if (type === FTP_OPERATION_TYPE.delete) {
            await this.deleteFromDirectory({ dir, entries, authUser });
            return null;
        }

        const destination = path.posix.dirname(PATH_SCHEMA.parse(first.destination_path));
        if (type === FTP_OPERATION_TYPE.copy) {
            await this.copyFromDirectory({ dir, entries, destination, authUser });
            return null;
        }

        await this.moveFromDirectory({ dir, entries, destination, authUser });
        return null;
    }

    private async recoverMove({ operation, authUser }: FtpRecoverOperationParams): Promise<void> {
        const started = performance.now();
        const { id, status, items } = operation;
        const { ftpOperationsFacade, ftpService } = this.dependencies;
        try {
            const directChildren = await ftpOperationsFacade.getAll({ userId: authUser.id, parentId: id });
            const compound = directChildren.find(({ type }) => type === FTP_OPERATION_TYPE.move);
            const move = compound ?? operation;
            const parent = compound ? operation : undefined;
            const children = compound
                ? await ftpOperationsFacade.getAll({ userId: authUser.id, parentId: compound.id })
                : directChildren;
            const copy = children.find(({ type }) => type === FTP_OPERATION_TYPE.copy);
            const deletion = children.find(({ type }) => type === FTP_OPERATION_TYPE.delete);
            if (
                status === FTP_OPERATION_STATUS.rollingBack ||
                compound?.status === FTP_OPERATION_STATUS.rollingBack ||
                compound?.status === FTP_OPERATION_STATUS.failed
            ) {
                let restored: boolean | undefined;
                if (compound?.status === FTP_OPERATION_STATUS.failed) {
                    restored = await this.rollbackMove({ ...operation, authUser, mode: "rename" });
                } else {
                    const targets = this.movePaths({ items: parent ? [...parent.items, ...move.items] : move.items });
                    await ftpService.withMoveReservation({
                        id,
                        authUser,
                        paths: targets,
                        execute: async () => {
                            restored = await this.rollbackMove({
                                ...move,
                                authUser,
                                parent,
                                operationId: id,
                                mode: deletion ? "delete" : copy ? "copy" : "rename",
                                children: children
                                    .filter(({ status }) => status !== FTP_OPERATION_STATUS.completed)
                                    .map(({ id }) => id)
                            });
                        }
                    });
                }

                if (restored) {
                    DefaultFtpFacade.LOGGER.info({
                        event: LOG_EVENT.sftpRecoveryCompleted,
                        message: "SFTP move rollback recovered",
                        context: `User: ${authUser.id}\nOperation: ${id}\nDuration: ${performance.now() - started} ms`
                    });
                }

                return;
            }

            if (compound?.status === FTP_OPERATION_STATUS.completed) {
                await ftpOperationsFacade.updateStatus({ id, status: FTP_OPERATION_STATUS.completed });
                this.retryDestinationThumbnails({ authUser, items: [...items, ...compound.items] });
                return;
            }

            const paths = this.movePaths({ items: move.items });
            const [first] = paths;
            if (!first) {
                await ftpOperationsFacade.updateStatus({ id, status: FTP_OPERATION_STATUS.completed });
                return;
            }

            const dir = path.posix.dirname(first.sourcePath);
            const destination = path.posix.dirname(first.destinationPath);
            let result: FtpMoveResponse | undefined;
            const onComplete: FtpMoveExecution["onComplete"] = async ({ list, onConnectionFailure }) => {
                result = await this.listMoveDirectories({ dir, destination, authUser, list, onConnectionFailure });
            };
            if (copy) {
                await ftpService.withMoveReservation({
                    id,
                    authUser,
                    paths: parent ? [...this.movePaths({ items: parent.items }), ...paths] : paths,
                    execute: async () => {
                        await this.completeCompoundMove({
                            dir,
                            destination,
                            authUser,
                            reservationId: id,
                            move,
                            parent,
                            copy,
                            deletion,
                            onComplete
                        });
                    }
                });
                this.retryDestinationThumbnails({
                    authUser,
                    items: parent ? [...parent.items, ...move.items] : move.items
                });
            } else {
                const remaining = items.filter(({ status }) => status !== FTP_OPERATION_ITEM_STATUS.applied);
                if (remaining.length) {
                    let disconnected = false;
                    const entries = await this.moveEntries({
                        dir,
                        destination,
                        authUser,
                        items: remaining,
                        onConnectionFailure: () => {
                            disconnected = true;
                        }
                    }).catch(async (error: unknown) => {
                        if (!disconnected) {
                            await this.rollbackMove({ ...operation, mode: "rename", authUser });
                        }

                        throw DefaultFtpFacade.operationError({
                            operation: "move",
                            error,
                            ownerId: authUser.id,
                            id,
                            connectionLost: disconnected
                        });
                    });
                    await this.executeMove({
                        dir,
                        destination,
                        authUser,
                        entries,
                        operation,
                        onEntry: async () => {},
                        onComplete
                    });
                } else {
                    await onComplete({});
                    await ftpOperationsFacade.updateStatus({ id, status: FTP_OPERATION_STATUS.completed });
                    this.retryDestinationThumbnails({ authUser, items });
                }
            }

            if (result) {
                this.notifyMoveDirectories({ dir, destination, authUser, result });
            }

            DefaultFtpFacade.LOGGER.info({
                event: LOG_EVENT.sftpRecoveryCompleted,
                message: "SFTP move recovery completed",
                context: `User: ${authUser.id}\nOperation: ${id}\nDuration: ${performance.now() - started} ms`
            });
        } catch (error) {
            if (
                error instanceof ApiError &&
                (error.code === API_ERROR.ftpMoveInterrupted || error.code === API_ERROR.ftpMoveFailed)
            ) {
                return;
            }

            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "SFTP move recovery failed",
                context: `User: ${authUser.id}\nOperation: ${id}`,
                error
            });
        }
    }

    private async listMoveDirectories({
        dir,
        destination,
        authUser,
        list,
        onConnectionFailure
    }: FtpMoveDirectoryRefresh): Promise<FtpMoveResponse> {
        this.clearDirectoryCache(authUser.id, dir);
        const origin = await this.listDirectory({ dir, authUser, pool: "transfer", list, onConnectionFailure });
        const target = await this.listDirectory({
            dir: destination,
            authUser,
            pool: "transfer",
            list,
            onConnectionFailure
        });
        return { origin, destination: target };
    }

    private notifyMoveDirectories({ dir, destination, authUser, result }: FtpMoveDirectoryNotification): void {
        this.notify({ authUser, dir, version: result.origin.hash });
        this.notify({ authUser, dir: destination, version: result.destination.hash });
    }

    private async executeMove({
        dir,
        destination,
        entries,
        authUser,
        onEntry,
        onComplete,
        operation
    }: FtpMoveExecution): Promise<void> {
        const { ftpService, ftpOperationsFacade, tx } = this.dependencies;
        const finished = Promise.withResolvers<void>();
        const activeIds: string[] = [];
        let current = operation;
        let pending: FtpMovePending | undefined;
        let compound: FtpCompoundMove | undefined;
        let atomicRolledBack = false;
        let connectionLost = false;
        const remaining = operation?.items.filter(({ status }) => status !== FTP_OPERATION_ITEM_STATUS.applied);
        let tracking = remaining ? this.trackOperationItems({ items: remaining }) : undefined;
        try {
            pending = await ftpService.move({
                dir,
                destination,
                entries,
                authUser,
                onEntry,
                operationId: operation?.id,
                onComplete: async (params) => {
                    await onComplete?.(params);
                    if (current) {
                        await ftpOperationsFacade.updateStatus({
                            id: current.id,
                            status: FTP_OPERATION_STATUS.completed
                        });
                    }
                },
                recoveryTargets: remaining?.map(({ destination_path, status }) => {
                    return {
                        destinationPath: PATH_SCHEMA.parse(destination_path),
                        partial: status === FTP_OPERATION_ITEM_STATUS.applying
                    };
                }),
                onPrepared: operation
                    ? undefined
                    : async ({ plans }) => {
                          const created = await this.prepareOperation({
                              plans,
                              authUser,
                              type: FTP_OPERATION_TYPE.move,
                              onPrepared: (created) => {
                                  activeIds.push(created.id);
                                  this.activeMoves.set(created.id, finished.promise);
                                  tracking = this.trackOperationItems({ items: created.items });
                              }
                          });
                          current = created;
                          return created.id;
                      },
                onStart: async (params) => {
                    await this.activateOperation();
                    await tracking?.onStart(params);
                },
                onApplied: async ({ index }) => {
                    await tracking?.onApplied({ index });
                },
                onDeferred: async ({ index }) => {
                    const items = remaining ?? current?.items;
                    if (items) {
                        await this.updateOperationItem({
                            item: items[index],
                            status: FTP_OPERATION_ITEM_STATUS.pending
                        });
                    }
                },
                onFailure: async ({ connectionLost: disconnected, reservationId }) => {
                    connectionLost ||= disconnected;
                    if (current && !connectionLost) {
                        await this.rollbackMove({ ...current, authUser, mode: "rename", operationId: reservationId });
                        atomicRolledBack = true;
                    }
                }
            });
            if (!pending) {
                if (current) {
                    this.retryDestinationThumbnails({ authUser, items: current.items });
                }

                return;
            }

            ApiError.handle([
                {
                    condition: !current || !pending.deferred,
                    message: "No se encontró el registro del movimiento",
                    apiError: API_ERROR.ftpMoveFailed
                }
            ]);
            const { id: reservationId, entries: deferredEntries, deferred } = pending;
            const parent = current!;
            const { id: sourceId, items: allItems } = parent;
            const items = deferred!.map((index) => (remaining ?? allItems)[index]);
            compound = await tx(async (clientTx) => {
                const { move, copy } = await ftpOperationsFacade.splitMove({
                    clientTx,
                    sourceId,
                    userId: authUser.id,
                    itemIds: items.map(({ id }) => id)
                });
                activeIds.push(move.id);
                this.activeMoves.set(move.id, finished.promise);
                return {
                    dir,
                    destination,
                    authUser,
                    reservationId,
                    move: { id: move.id, items },
                    parent,
                    copy: { id: copy.id, status: FTP_OPERATION_STATUS.pending },
                    entries: deferredEntries,
                    onEntry,
                    onComplete
                };
            });
            parent.items = allItems.filter((item) => !items.includes(item));
            await this.completeCompoundMove(compound);
            this.retryDestinationThumbnails({ authUser, items: allItems });
        } catch (error) {
            if (error instanceof ApiError && error.code === API_ERROR.ftpMoveInterrupted) {
                throw error;
            }

            if (connectionLost || (current && !ftpService.isSessionActive({ ownerId: authUser.id }))) {
                const queued = current ?? (await this.getQueuedOperation());
                throw DefaultFtpFacade.operationError({
                    operation: "move",
                    error,
                    ownerId: authUser.id,
                    id: queued?.id,
                    connectionLost: true
                });
            }

            if (compound && error instanceof ApiError && error.code === API_ERROR.ftpMoveFailed) {
                throw error;
            }

            if (current && !atomicRolledBack) {
                await this.rollbackMove({
                    ...current,
                    authUser,
                    mode: "rename",
                    operationId: pending?.id
                });
            }

            throw DefaultFtpFacade.operationError({
                operation: "move",
                error,
                ownerId: authUser.id,
                id: current?.id,
                connectionLost: false
            });
        } finally {
            try {
                if (pending) {
                    await ftpService.finishMove({ id: pending.id, authUser, rollback: false });
                }
            } finally {
                for (const id of activeIds) {
                    this.activeMoves.delete(id);
                }

                finished.resolve();
            }
        }
    }

    private async completeCompoundMove(params: FtpCompoundMove): Promise<void> {
        const { dir, destination, authUser, reservationId, move, parent, copy, entries, onEntry, onComplete } = params;
        const { ftpService, ftpOperationsFacade, tx } = this.dependencies;
        const { applied, applying } = FTP_OPERATION_ITEM_STATUS;
        let { deletion } = params;
        let connectionLost = false;
        const onConnectionFailure = () => {
            connectionLost = true;
        };
        try {
            if (!deletion) {
                const remaining = move.items.filter(({ status }) => status !== applied);
                if (copy.status !== FTP_OPERATION_STATUS.completed && remaining.length) {
                    const source =
                        entries ?? (await this.moveEntries({ dir, authUser, items: remaining, onConnectionFailure }));
                    await ftpService.copy({
                        dir,
                        entries: source,
                        destination,
                        authUser,
                        operationId: reservationId,
                        recoveryTargets: remaining.map(({ destination_path, status }) => {
                            return {
                                destinationPath: PATH_SCHEMA.parse(destination_path),
                                partial: status === applying,
                                resolveCollision: status !== applying
                            };
                        }),
                        ...this.trackOperationItems({ items: remaining }),
                        onFailure: async (failure) => {
                            connectionLost = failure.connectionLost;
                        }
                    });
                }

                deletion = await tx(async (clientTx) => {
                    const result = await ftpOperationsFacade.startMoveDelete({
                        clientTx,
                        parentId: move.id,
                        copyId: copy.id,
                        userId: authUser.id
                    });
                    return { id: result.id, status: FTP_OPERATION_STATUS.pending };
                });
                for (const item of move.items) {
                    item.status = FTP_OPERATION_ITEM_STATUS.pending;
                }
            }

            const remaining =
                deletion.status === FTP_OPERATION_STATUS.completed
                    ? []
                    : move.items.filter(({ status }) => status !== applied);
            if (remaining.length) {
                const byName = new Map(
                    remaining.map((item) => [path.posix.basename(PATH_SCHEMA.parse(item.source_path)), item])
                );
                const callbacks = this.deleteItemCallbacks({ dir, authUser, items: remaining });
                await ftpService.delete({
                    dir,
                    entries: [...byName.keys()].map(
                        (name) => entries?.find((entry) => entry.name === name) ?? { name }
                    ),
                    authUser,
                    recovery: true,
                    operationId: reservationId,
                    onStart: callbacks.onStart,
                    onApplied: callbacks.onApplied,
                    onEntry: async (entry) => {
                        const item = byName.get(entry.name);
                        if (item) {
                            await onEntry?.(entry, path.posix.basename(PATH_SCHEMA.parse(item.destination_path)));
                        }
                    },
                    onConnectionFailure,
                    onComplete: async ({ list }) => {
                        await onComplete?.({ list, onConnectionFailure });
                    }
                });
            } else {
                await onComplete?.({ onConnectionFailure });
            }

            await this.updateOperationStatuses({
                ids: parent ? [deletion.id, move.id, parent.id] : [deletion.id, move.id],
                status: FTP_OPERATION_STATUS.completed
            });
        } catch (error) {
            connectionLost ||= !ftpService.isSessionActive({ ownerId: authUser.id });
            if (!connectionLost) {
                await this.rollbackMove({
                    ...move,
                    parent,
                    authUser,
                    mode: deletion ? "delete" : "copy",
                    operationId: reservationId,
                    children: deletion ? [deletion.id] : [copy.id]
                });
            }

            throw DefaultFtpFacade.operationError({
                operation: "move",
                error,
                ownerId: authUser.id,
                id: move.id,
                connectionLost
            });
        }
    }

    private async rollbackMove({
        id,
        items,
        mode,
        authUser,
        operationId,
        children = [],
        parent
    }: FtpMoveRollback): Promise<boolean | undefined> {
        let connectionLost = false;
        let recorded = false;
        let restored = true;
        const { ftpService } = this.dependencies;
        const targets = items.filter(({ status }) => {
            return (
                status !== FTP_OPERATION_ITEM_STATUS.restored &&
                (mode === "delete" || status !== FTP_OPERATION_ITEM_STATUS.pending)
            );
        });
        try {
            await this.updateOperationStatuses({
                ids: parent ? [parent.id, id, ...children] : [id, ...children],
                status: FTP_OPERATION_STATUS.rollingBack
            });
            recorded = true;

            if (mode === "copy") {
                await this.deleteRollbackTargets({
                    items: targets,
                    authUser,
                    operationId,
                    onConnectionFailure: () => {
                        connectionLost = true;
                    }
                });
            }

            if (mode !== "copy" && targets.length) {
                await ftpService.restoreMove({
                    authUser,
                    paths: this.movePaths({ items: targets }).map((target, index) => {
                        return {
                            ...target,
                            partial: targets[index].status === FTP_OPERATION_ITEM_STATUS.applying
                        };
                    }),
                    mode,
                    operationId,
                    onRestoring: async ({ index }) => {
                        await this.updateOperationItem({
                            item: targets[index],
                            status: FTP_OPERATION_ITEM_STATUS.restoring
                        });
                    },
                    onRestored: async ({ index }) => {
                        await this.updateOperationItem({
                            item: targets[index],
                            status: FTP_OPERATION_ITEM_STATUS.restored
                        });
                    },
                    onConnectionFailure: () => {
                        connectionLost = true;
                    }
                });
            }
        } catch (error) {
            restored = false;
            connectionLost ||= SftpErrors.isDisconnection(error);
            const unrestored = targets
                .filter(({ status }) => status !== FTP_OPERATION_ITEM_STATUS.restored)
                .map(({ source_path, destination_path }) => `${source_path} → ${destination_path}`);
            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "SFTP move rollback failed",
                context: `User: ${authUser.id}\nOperation: ${id}\nUnrestored paths: ${unrestored.join(", ")}`,
                error
            });
        }

        if (!recorded || connectionLost) {
            return undefined;
        }

        try {
            await this.updateOperationStatuses({ ids: [...children, id], status: FTP_OPERATION_STATUS.failed });
        } catch (error) {
            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "Could not record the outcome of the SFTP move rollback",
                context: `User: ${authUser.id}\nOperation: ${id}`,
                error
            });
            return undefined;
        }

        if (parent) {
            const restoredParent = await this.rollbackMove({
                ...parent,
                authUser,
                mode: "rename",
                operationId
            });
            return restoredParent === undefined ? undefined : restored && restoredParent;
        }

        return restored;
    }

    /**
     * Confirms related operation states together
     *
     * @param params.ids Operation identifiers
     * @param params.status Resulting operation status
     */
    private async updateOperationStatuses({ ids, status }: FtpOperationStatusesUpdate): Promise<void> {
        const { ftpOperationsFacade, tx } = this.dependencies;
        if (ids.length === 1) {
            await ftpOperationsFacade.updateStatus({ id: ids[0], status });
            return;
        }

        await tx(async (clientTx) => {
            for (const id of ids) {
                await ftpOperationsFacade.updateStatusInTransaction({ clientTx, id, status });
            }
        });
    }

    private trackOperationItems({
        items
    }: FtpTrackedOperationItems): Pick<FtpCopyTrackingCallbacks, "onStart" | "onApplied"> {
        return {
            onStart: async ({ index, destinationPath }) => {
                const item = items[index];
                await this.dependencies.ftpOperationsFacade.updateItemDestination({
                    id: item.id,
                    destination_path: destinationPath,
                    status: FTP_OPERATION_ITEM_STATUS.applying
                });
                item.destination_path = destinationPath;
                if ("status" in item) {
                    item.status = FTP_OPERATION_ITEM_STATUS.applying;
                }
            },
            onApplied: async ({ index }) => {
                await this.updateOperationItem({ item: items[index], status: FTP_OPERATION_ITEM_STATUS.applied });
            }
        };
    }

    private async updateOperationItem({ item, status }: FtpTrackedItemStatusUpdate): Promise<void> {
        await this.dependencies.ftpOperationsFacade.updateItemStatus({ id: item.id, status });
        if ("status" in item) {
            item.status = status;
        }
    }

    private movePaths({ items }: FtpMoveItemTracking): FtpCopyPlan[] {
        return items.map(({ source_path, destination_path }) => {
            return {
                sourcePath: PATH_SCHEMA.parse(source_path),
                destinationPath: PATH_SCHEMA.parse(destination_path)
            };
        });
    }

    private async moveEntries({
        dir,
        destination,
        authUser,
        items,
        onConnectionFailure
    }: FtpMoveEntryLookup): Promise<FtpEntry[]> {
        const { ftpService, ftpMapper } = this.dependencies;
        const source = ftpMapper.entriesFromSource(
            await ftpService.dir({ dir, authUser, pool: "transfer", onConnectionFailure })
        );
        const origins = new Map(source.map(({ name, type }) => [name, type]));
        const destinations = new Map<string, FtpEntry["type"]>();
        if (
            destination &&
            items.some(({ source_path }) => !origins.has(path.posix.basename(PATH_SCHEMA.parse(source_path))))
        ) {
            const target = ftpMapper.entriesFromSource(
                await ftpService.dir({ dir: destination, authUser, pool: "transfer", onConnectionFailure })
            );
            for (const { name, type } of target) {
                destinations.set(name, type);
            }
        }

        return items.map(({ source_path, destination_path }) => {
            const name = path.posix.basename(PATH_SCHEMA.parse(source_path));
            const type =
                origins.get(name) ??
                (destination ? destinations.get(path.posix.basename(PATH_SCHEMA.parse(destination_path))) : undefined);
            ApiError.handle([
                {
                    condition: !type,
                    message: "No se encontró el elemento del movimiento",
                    apiError: API_ERROR.ftpMoveFailed
                }
            ]);
            return { name, type: type! };
        });
    }

    private static operationError({ operation, error, ownerId, id, connectionLost }: FtpOperationFailure): ApiError {
        if (error instanceof ApiError && error.code === ftpQueuePersistenceFailed) {
            return error;
        }

        DefaultFtpFacade.LOGGER.error({
            event: LOG_EVENT.sftpOperationFailed,
            message: `SFTP ${operation} ${connectionLost ? "connection closed" : "failed"}`,
            context: `User: ${ownerId}${id ? `\nOperation: ${id}` : ""}`,
            error
        });

        const copy = operation === "copy";
        if (connectionLost) {
            const interruptionCode = copy ? API_ERROR.ftpCopyInterrupted : API_ERROR.ftpMoveInterrupted;
            return SftpErrors.disconnected({ interruptionCode: id ? interruptionCode : undefined, cause: error });
        }

        return new ApiError({
            message: copy ? "Error al copiar los archivos" : "Error al mover los archivos",
            apiError: copy ? API_ERROR.ftpCopyFailed : API_ERROR.ftpMoveFailed,
            cause: error
        });
    }

    private async refreshDirectory(params: FtpFacadeDirectoryList): Promise<FtpDirectoryResponse> {
        const { dir, authUser } = params;
        const result = await this.listDirectory(params);
        this.notify({ authUser, dir, version: result.hash });
        return result;
    }

    private async listDirectory({
        dir,
        authUser,
        pool,
        onConnectionFailure,
        list = (directory) => {
            return this.dependencies.ftpService.dir({
                dir: directory,
                authUser,
                ...(pool ? { pool } : {}),
                ...(onConnectionFailure ? { onConnectionFailure } : {})
            });
        }
    }: FtpFacadeDirectoryList): Promise<FtpDirectoryResponse> {
        const source = await list(dir);
        const result = this.dependencies.ftpMapper.entriesFromSource(source);
        this.syncThumbnails({ dir, entries: result, authUser });
        const hash = await this.watchDirectory({ dir, authUser, entries: result });
        return { hash, data: this.dependencies.ftpMapper.entriesToDomain(result) };
    }

    private async recoverCopy({ operation, authUser }: FtpRecoverOperationParams): Promise<void> {
        const started = performance.now();
        const { id, items, status } = operation;
        let notification: FtpNotificationParams | undefined;
        let connectionLost = false;
        try {
            if (status === FTP_OPERATION_STATUS.rollingBack) {
                await this.cleanupOperation({ id, items, authUser });
            } else {
                const remaining = items.filter(({ status }) => status !== FTP_OPERATION_ITEM_STATUS.applied);
                const [first] = remaining;
                if (first) {
                    ApiError.handle([
                        {
                            condition: remaining.some(({ source_path, destination_path }) => {
                                return (
                                    !PATH_SCHEMA.safeParse(source_path).success ||
                                    !PATH_SCHEMA.safeParse(destination_path).success
                                );
                            }),
                            message: "La copia contiene una ruta no válida",
                            apiError: API_ERROR.ftpCopyFailed
                        }
                    ]);
                    const dir = path.posix.dirname(first.source_path!);
                    const destination = path.posix.dirname(first.destination_path!);
                    ApiError.handle([
                        {
                            condition: remaining.some(({ source_path, destination_path }) => {
                                return (
                                    path.posix.dirname(source_path!) !== dir ||
                                    path.posix.dirname(destination_path!) !== destination
                                );
                            }),
                            message: "Los elementos de la copia no comparten origen y destino",
                            apiError: API_ERROR.ftpCopyFailed
                        }
                    ]);
                    const source = await this.dependencies.ftpService.dir({
                        dir,
                        authUser,
                        pool: "transfer",
                        onConnectionFailure: () => {
                            connectionLost = true;
                        }
                    });
                    const available = new Map(
                        this.dependencies.ftpMapper
                            .entriesFromSource(source.filter(({ type }) => type === "d" || type === "-"))
                            .map(({ name, type }) => [name, type])
                    );
                    const entries = remaining.map(({ source_path }) => {
                        const name = path.posix.basename(source_path!);
                        const type = available.get(name);
                        ApiError.handle([
                            {
                                condition: !type,
                                message: "No se encontró el origen de la copia",
                                apiError: API_ERROR.ftpCopyFailed
                            }
                        ]);
                        return { name, type: type! };
                    });
                    await this.dependencies.ftpService.copy({
                        dir,
                        entries,
                        destination,
                        authUser,
                        recoveryTargets: remaining.map(({ destination_path, status }) => {
                            return {
                                destinationPath: destination_path!,
                                partial: status === FTP_OPERATION_ITEM_STATUS.applying
                            };
                        }),
                        ...this.trackCopy({ id, items: remaining, authUser, recovering: true }),
                        onComplete: async ({ list, onConnectionFailure }) => {
                            const { hash } = await this.listDirectory({
                                dir: destination,
                                authUser,
                                pool: "transfer",
                                list,
                                onConnectionFailure
                            });
                            notification = { authUser, dir: destination, version: hash };
                        }
                    });
                }

                await this.dependencies.ftpOperationsFacade.updateStatus({
                    id,
                    status: FTP_OPERATION_STATUS.completed
                });
                if (notification) {
                    this.notify(notification);
                }

                this.retryDestinationThumbnails({ authUser, items });
            }

            DefaultFtpFacade.LOGGER.info({
                event: LOG_EVENT.sftpRecoveryCompleted,
                message: "SFTP copy recovery completed",
                context: `User: ${authUser.id}\nOperation: ${id}\nDuration: ${performance.now() - started} ms`
            });
        } catch (error) {
            if (error instanceof ApiError && error.code === API_ERROR.ftpCopyInterrupted) {
                return;
            }

            if (
                !connectionLost &&
                status === FTP_OPERATION_STATUS.pending &&
                error instanceof ApiError &&
                error.code === API_ERROR.ftpCopyFailed
            ) {
                try {
                    const current = await this.dependencies.ftpOperationsFacade.getById({ id });
                    if (current?.status === FTP_OPERATION_STATUS.failed) {
                        return;
                    }

                    if (current) {
                        await this.dependencies.ftpOperationsFacade.updateStatus({
                            id,
                            status: FTP_OPERATION_STATUS.rollingBack
                        });
                        await this.cleanupOperation({ id, items: current.items, authUser });
                        return;
                    }
                } catch (cleanupError) {
                    DefaultFtpFacade.LOGGER.warn({
                        event: backgroundFailed,
                        message: "SFTP copy recovery cleanup failed",
                        context: `User: ${authUser.id}\nOperation: ${id}`,
                        error: cleanupError
                    });
                    return;
                }
            }

            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "SFTP copy recovery failed",
                context: `User: ${authUser.id}\nOperation: ${id}`,
                error
            });
        }
    }

    private trackCopy({ id, items, authUser, recovering }: FtpCopyTrackingParams): FtpCopyTrackingCallbacks {
        const { ftpOperationsFacade, tx } = this.dependencies;
        return {
            ...this.trackOperationItems({ items }),
            onFailure: async (failure) => {
                if (!failure.connectionLost) {
                    let recorded = true;
                    try {
                        await tx(async (clientTx) => {
                            await ftpOperationsFacade.updateStatusInTransaction({
                                clientTx,
                                id,
                                status: FTP_OPERATION_STATUS.rollingBack
                            });
                            await failure.forStartedItems(async ({ index }) => {
                                await ftpOperationsFacade.updateItemStatus({
                                    clientTx,
                                    id: items[index].id,
                                    status: FTP_OPERATION_ITEM_STATUS.restoring
                                });
                            });
                        });
                    } catch (error) {
                        recorded = false;
                        DefaultFtpFacade.LOGGER.warn({
                            event: backgroundFailed,
                            message: "Failed to record SFTP copy rollback",
                            context: `User: ${authUser.id}\nOperation: ${id}`,
                            error
                        });
                    }

                    try {
                        const cleaned = await failure.cleanup();
                        if (recorded && cleaned) {
                            await tx(async (clientTx) => {
                                await failure.forStartedItems(async ({ index }) => {
                                    await ftpOperationsFacade.updateItemStatus({
                                        clientTx,
                                        id: items[index].id,
                                        status: FTP_OPERATION_ITEM_STATUS.restored
                                    });
                                });
                                if (!recovering && !failure.connectionLost) {
                                    await ftpOperationsFacade.updateStatusInTransaction({
                                        clientTx,
                                        id,
                                        status: FTP_OPERATION_STATUS.failed
                                    });
                                }
                            });
                        }

                        if (recorded && !cleaned && !failure.connectionLost) {
                            await ftpOperationsFacade.updateStatus({ id, status: FTP_OPERATION_STATUS.failed });
                        }
                    } catch (error) {
                        DefaultFtpFacade.LOGGER.warn({
                            event: backgroundFailed,
                            message: "SFTP copy rollback failed",
                            context: `User: ${authUser.id}\nOperation: ${id}`,
                            error
                        });
                    }
                }

                throw DefaultFtpFacade.operationError({
                    operation: "copy",
                    error: failure.error,
                    connectionLost: failure.connectionLost,
                    ownerId: authUser.id,
                    id
                });
            }
        };
    }

    private async cleanupOperation({ id, items, authUser }: FtpOperationCleanupParams): Promise<void> {
        let connectionLost = false;
        try {
            await this.deleteRollbackTargets({
                items,
                authUser,
                onConnectionFailure: () => {
                    connectionLost = true;
                }
            });
        } catch (error) {
            if (!connectionLost && !SftpErrors.isDisconnection(error)) {
                await this.recordOperationFailure({ id, ownerId: authUser.id });
            }

            throw error;
        }

        await this.dependencies.ftpOperationsFacade.updateStatus({ id, status: FTP_OPERATION_STATUS.failed });
    }

    private async deleteRollbackTargets({
        items,
        authUser,
        operationId,
        onConnectionFailure
    }: FtpRollbackTargetCleanup): Promise<void> {
        const targets = new Map<string, Map<string, FtpTrackedItemStatusUpdate["item"]>>();
        for (const item of items) {
            const { destination_path, status } = item;
            if (status === FTP_OPERATION_ITEM_STATUS.pending || status === FTP_OPERATION_ITEM_STATUS.restored) {
                continue;
            }

            const destination = PATH_SCHEMA.parse(destination_path);
            const dir = path.posix.dirname(destination);
            const directoryItems = targets.get(dir) ?? new Map();
            directoryItems.set(path.posix.basename(destination), item);
            targets.set(dir, directoryItems);
        }

        for (const [dir, directoryItems] of targets) {
            await this.dependencies.ftpService.delete({
                dir,
                entries: [...directoryItems.keys()].map((name) => ({ name })),
                authUser,
                operationId,
                onConnectionFailure,
                recovery: true,
                onStart: async ({ name }) => {
                    await this.updateOperationItem({
                        item: directoryItems.get(name)!,
                        status: FTP_OPERATION_ITEM_STATUS.restoring
                    });
                },
                onApplied: async ({ name }) => {
                    await this.updateOperationItem({
                        item: directoryItems.get(name)!,
                        status: FTP_OPERATION_ITEM_STATUS.restored
                    });
                }
            });
        }
    }

    private async rollbackUpload({ id, authUser, cancelled }: FtpRollbackUploadParams): Promise<void> {
        const operation = this.uploadOperations.get(id);
        if (!operation || operation.ownerId !== authUser.id) {
            return;
        }

        const existing = this.uploadRollbacks.get(id);
        if (existing) {
            await existing;
            return;
        }

        const rollback = (async () => {
            let recorded = true;
            try {
                try {
                    await this.dependencies.ftpOperationsFacade.updateStatus({
                        id: operation.id,
                        status: FTP_OPERATION_STATUS.rollingBack
                    });
                } catch (error) {
                    recorded = false;
                    DefaultFtpFacade.LOGGER.warn({
                        event: backgroundFailed,
                        message: "Failed to record upload rollback",
                        context: `User: ${authUser.id}\nOperation: ${operation.id}`,
                        error
                    });
                }
                const result = await this.dependencies.ftpService.rollbackUpload({ id, authUser });
                if (recorded && !result.connectionLost) {
                    await this.dependencies.ftpOperationsFacade.updateStatus({
                        id: operation.id,
                        status:
                            cancelled && !result.failed ? FTP_OPERATION_STATUS.cancelled : FTP_OPERATION_STATUS.failed
                    });
                }

                if (cancelled && !result.failed && !result.connectionLost) {
                    DefaultFtpFacade.LOGGER.info({
                        event: LOG_EVENT.sftpOperationCancelled,
                        message: "SFTP upload cancelled",
                        context: `User: ${authUser.id}\nTransfer: ${id}\nOperation: upload\nReceived size: ${result.sizeBytes} bytes\nDuration: ${result.durationMs} ms`
                    });
                }
            } catch (error) {
                DefaultFtpFacade.LOGGER.warn({
                    event: backgroundFailed,
                    message: "SFTP upload rollback failed",
                    context: `User: ${authUser.id}\nOperation: ${operation.id}`,
                    error
                });
            } finally {
                this.activeUploads.delete(operation.id);
                this.uploadOperations.delete(id);
            }
        })();
        this.uploadRollbacks.set(id, rollback);
        try {
            await rollback;
        } finally {
            this.uploadRollbacks.delete(id);
        }
    }

    private async recoverUpload({ operation, authUser }: FtpRecoverOperationParams): Promise<void> {
        const started = performance.now();
        try {
            await this.dependencies.ftpOperationsFacade.updateStatus({
                id: operation.id,
                status: FTP_OPERATION_STATUS.rollingBack
            });
            await this.cleanupOperation({ id: operation.id, items: operation.items, authUser });
            DefaultFtpFacade.LOGGER.info({
                event: LOG_EVENT.sftpRecoveryCompleted,
                message: "SFTP upload cleanup recovered",
                context: `User: ${authUser.id}\nOperation: ${operation.id}\nDuration: ${performance.now() - started} ms`
            });
        } catch (error) {
            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "SFTP upload recovery failed",
                context: `User: ${authUser.id}\nOperation: ${operation.id}`,
                error
            });
        }
    }

    private async recoverDelete({ operation, authUser }: FtpRecoverOperationParams): Promise<void> {
        const started = performance.now();
        const remaining = operation.items.filter(({ status }) => status !== FTP_OPERATION_ITEM_STATUS.applied);
        const paths = remaining.map(({ source_path }) => source_path);
        let connectionLost = false;
        let deleted = false;
        try {
            ApiError.handle([
                {
                    condition: paths.some((source) => !PATH_SCHEMA.safeParse(source).success),
                    message: "La operación de borrado contiene un origen no válido",
                    apiError: API_ERROR.ftpDeleteFailed
                }
            ]);
            if (paths.length) {
                const dir = path.posix.dirname(paths[0]!);
                ApiError.handle([
                    {
                        condition: paths.some((source) => path.posix.dirname(source!) !== dir),
                        message: "Los elementos no comparten directorio",
                        apiError: API_ERROR.ftpDeleteFailed
                    }
                ]);
                const entries = paths.map((source) => ({ name: path.posix.basename(source!) }));
                await this.dependencies.ftpService.delete({
                    dir,
                    entries,
                    authUser,
                    recovery: true,
                    onConnectionFailure: () => {
                        connectionLost = true;
                    },
                    ...this.deleteItemCallbacks({ dir, authUser, items: remaining })
                });
                this.clearDirectoryCache(authUser.id, dir);
            }

            deleted = true;
            await this.dependencies.ftpOperationsFacade.updateStatus({
                id: operation.id,
                status: FTP_OPERATION_STATUS.completed
            });
            DefaultFtpFacade.LOGGER.info({
                event: LOG_EVENT.sftpRecoveryCompleted,
                message: "SFTP delete recovered",
                context: `User: ${authUser.id}\nOperation: ${operation.id}\nDuration: ${performance.now() - started} ms`
            });
        } catch (error) {
            if (!connectionLost && !deleted) {
                await this.recordOperationFailure({ id: operation.id, ownerId: authUser.id });
            }

            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "SFTP delete recovery failed",
                context: `User: ${authUser.id}\nOperation: ${operation.id}`,
                error
            });
        }
    }

    private deleteItemCallbacks({
        dir,
        authUser,
        items
    }: FtpDirectoryParams & Pick<FtpOperationCreated, "items">): Required<
        Pick<FtpDeleteParams, "onStart" | "onEntry" | "onApplied">
    > {
        const ids = new Map<string, string[]>();
        let currentId: string | undefined;
        for (const { id, source_path } of items) {
            const name = path.posix.basename(source_path!);
            ids.set(name, [...(ids.get(name) ?? []), id]);
        }
        return {
            onStart: async ({ name }) => {
                currentId = ids.get(name)?.shift();
                ApiError.handle([
                    {
                        condition: !currentId,
                        message: "No se encontró el elemento del borrado",
                        apiError: API_ERROR.ftpDeleteFailed
                    }
                ]);
                await this.dependencies.ftpOperationsFacade.updateItemStatus({
                    id: currentId!,
                    status: FTP_OPERATION_ITEM_STATUS.applying
                });
            },
            onEntry: async ({ name, type }) => {
                if (type === directoryType) {
                    this.clearDirectoryCache(authUser.id, path.posix.join(dir, name));
                }
            },
            onApplied: async () => {
                await this.dependencies.ftpOperationsFacade.updateItemStatus({
                    id: currentId!,
                    status: FTP_OPERATION_ITEM_STATUS.applied
                });
            }
        };
    }

    private async recordOperationFailure({ id, ownerId }: FtpOwnerParams & { id: string }): Promise<void> {
        try {
            await this.dependencies.ftpOperationsFacade.updateStatus({ id, status: FTP_OPERATION_STATUS.failed });
        } catch (error) {
            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "Failed to record SFTP operation outcome",
                context: `User: ${ownerId}\nOperation: ${id}`,
                error
            });
        }
    }

    private clearDirectoryCache(ownerId: string, dir: string): void {
        this.dependencies.memoryCache.delete(ownerId, dir);
        this.dependencies.directoryCache.delete(ownerId, dir);
        const jobKey = DefaultFtpFacade.getDirectoryKey(ownerId, dir);
        this.thumbnailJobs.delete(jobKey);
    }

    private notify({ authUser, dir, version }: FtpNotificationParams): void {
        const relativeDir = dir === "." ? " " : dir;
        this.dependencies.socketSessionsFacade.notify({
            entity: SOCKET_ENTITY.ftp,
            data: { dir: relativeDir, version },
            ownerId: authUser.id
        });
    }

    /**
     * Retries thumbnails after the destination has finished writing
     *
     * @param params.authUser SFTP session user
     * @param params.items Operation items with their destination paths
     */
    private retryDestinationThumbnails({ authUser, items }: FtpThumbnailRetryParams): void {
        const { id: ownerId } = authUser;
        const { memoryCache } = this.dependencies;
        const roots = items.flatMap(({ destination_path }) => {
            return destination_path === null ? [] : [path.posix.normalize(destination_path)];
        });
        if (!roots.length) {
            return;
        }

        for (const dir of memoryCache.keys(ownerId)) {
            const directory = path.posix.normalize(dir);
            if (
                !roots.some((root) => {
                    return (
                        directory === path.posix.dirname(root) || directory === root || directory.startsWith(`${root}/`)
                    );
                })
            ) {
                continue;
            }

            const cached = memoryCache.get(ownerId, dir);
            if (!cached) {
                continue;
            }

            const jobKey = DefaultFtpFacade.getDirectoryKey(ownerId, dir);
            const active = this.thumbnailJobs.get(jobKey);
            const bufferMap = new Map(cached);
            const pending: string[] = [];
            for (const name of new Set([...bufferMap.keys(), ...(active?.keys() ?? [])])) {
                const entryPath = path.posix.join(dir, name);
                if (!roots.some((root) => entryPath === root || entryPath.startsWith(`${root}/`))) {
                    continue;
                }

                const thumbnail = bufferMap.get(name);
                if (thumbnail) {
                    continue;
                }

                const job = active?.get(name);
                if (job) {
                    job.retryOnFailure = true;
                    continue;
                }

                if (thumbnail === null) {
                    bufferMap.delete(name);
                    pending.push(name);
                }
            }

            if (pending.length) {
                memoryCache.set(ownerId, dir, bufferMap);
                this.queueThumbnails({ dir, names: pending, authUser });
            }
        }
    }

    private syncThumbnails({ dir, entries, authUser }: FtpThumbnailSyncParams): void {
        const names = entries.filter(({ supportsThumbnail }) => supportsThumbnail).map(({ name }) => name);
        const cachedBufferMap = this.dependencies.memoryCache.get(authUser.id, dir);
        const bufferMap = new Map(cachedBufferMap);
        const removedNames = new Set(bufferMap.keys());
        const missingNames = names.filter((name) => !removedNames.delete(name));
        for (const name of removedNames) {
            bufferMap.delete(name);
        }

        if (!cachedBufferMap || removedNames.size) {
            this.dependencies.memoryCache.set(authUser.id, dir, bufferMap);
        }

        const jobKey = DefaultFtpFacade.getDirectoryKey(authUser.id, dir);
        const thumbnailJobs = this.thumbnailJobs.get(jobKey);
        const nameSet = new Set(names);
        for (const name of thumbnailJobs?.keys() ?? []) {
            if (!nameSet.has(name)) {
                thumbnailJobs?.delete(name);
            }
        }

        if (!thumbnailJobs?.size) {
            this.thumbnailJobs.delete(jobKey);
        }

        this.queueThumbnails({ dir, names: missingNames, authUser });
    }

    private queueThumbnails({ dir, names, authUser }: FtpThumbnailQueueParams): void {
        const jobKey = DefaultFtpFacade.getDirectoryKey(authUser.id, dir);
        const activeJobs = this.thumbnailJobs.get(jobKey) ?? new Map<string, FtpThumbnailJob>();
        const jobs = new Map<string, FtpThumbnailJob>();
        for (const name of names) {
            if (activeJobs.has(name)) {
                continue;
            }

            const job = { retryOnFailure: false };
            jobs.set(name, job);
            activeJobs.set(name, job);
        }

        if (jobs.size) {
            this.thumbnailJobs.set(jobKey, activeJobs);
            void FTP_QUEUE_CONTEXT.exit(() => this.getThumbnails({ dir, authUser, jobKey, jobs }));
        }
    }

    private takeThumbnailJob({ jobKey, name, job }: FtpThumbnailJobParams): boolean {
        const activeJobs = this.thumbnailJobs.get(jobKey);
        if (!activeJobs || activeJobs.get(name) !== job) {
            return false;
        }

        activeJobs.delete(name);
        if (!activeJobs.size) {
            this.thumbnailJobs.delete(jobKey);
        }

        return true;
    }

    private async getThumbnails({ dir, authUser, jobKey, jobs }: FtpThumbnailFetchParams): Promise<void> {
        const { memoryCache } = this.dependencies;
        try {
            await this.dependencies.ftpService.getThumbnails({
                dir,
                names: [...jobs.keys()],
                authUser,
                callback: async ({ name, thumbnail }) => {
                    const job = jobs.get(name);
                    if (!job || !this.takeThumbnailJob({ jobKey, name, job })) {
                        return;
                    }

                    const cached = memoryCache.get(authUser.id, dir);
                    if (!cached) {
                        return;
                    }

                    const bufferMap = new Map(cached);
                    if (job.retryOnFailure && thumbnail === null) {
                        bufferMap.delete(name);
                        memoryCache.set(authUser.id, dir, bufferMap);
                        this.queueThumbnails({ dir, names: [name], authUser });
                        return;
                    }

                    memoryCache.set(authUser.id, dir, bufferMap.set(name, thumbnail));
                }
            });
        } catch (error) {
            if (!(error instanceof ApiError)) {
                DefaultFtpFacade.LOGGER.error({
                    event: backgroundFailed,
                    message: "Thumbnail background task failed",
                    context: `User: ${authUser.id}\nDirectory: ${dir}`,
                    error
                });
            }

            const retries: string[] = [];
            for (const [name, job] of jobs) {
                if (this.takeThumbnailJob({ jobKey, name, job }) && job.retryOnFailure) {
                    retries.push(name);
                }
            }

            if (retries.length && memoryCache.has(authUser.id, dir)) {
                this.queueThumbnails({ dir, names: retries, authUser });
            }
        }
    }

    private async watchDirectory({ dir, authUser, entries, hash }: FtpWatchDirectoryParams): Promise<string> {
        const ownerId = authUser.id;
        const watcherKey = DefaultFtpFacade.getDirectoryKey(ownerId, dir);
        const directoryHash = hash === undefined ? DefaultFtpFacade.hashDirectory(entries) : hash;
        this.dependencies.directoryCache.set(ownerId, dir, { hash: directoryHash });
        if (!this.watchedDirectories.has(watcherKey)) {
            this.watchedDirectories.add(watcherKey);
            setTimeout(() => this.checkDirectory(ownerId, dir), ftpDirectoryCheckTimeout);
        }

        return directoryHash;
    }

    private async checkDirectory(ownerId: string, dir: string): Promise<void> {
        const cachedDirectory = this.dependencies.directoryCache.get(ownerId, dir);
        if (!cachedDirectory) {
            this.watchedDirectories.delete(DefaultFtpFacade.getDirectoryKey(ownerId, dir));
            return;
        }

        try {
            const source = await this.dependencies.ftpService.dir({
                dir,
                authUser: { id: ownerId },
                watcher: true
            });
            if (!source) {
                const sessionActive = this.dependencies.ftpService.isSessionActive({ ownerId });
                if (!sessionActive && this.dependencies.directoryCache.get(ownerId, dir) === cachedDirectory) {
                    this.dependencies.directoryCache.delete(ownerId, dir);
                }
            }

            if (source && this.dependencies.directoryCache.get(ownerId, dir) === cachedDirectory) {
                const entries = this.dependencies.ftpMapper.entriesFromSource(source);
                const hash = DefaultFtpFacade.hashDirectory(entries);
                if (hash !== cachedDirectory.hash) {
                    this.dependencies.directoryCache.set(ownerId, dir, { ...cachedDirectory, hash });
                    this.notify({ authUser: { id: ownerId }, dir, version: hash });
                }
            }
        } catch (error) {
            if (
                error instanceof ApiError &&
                error.code === API_ERROR.ftpPoolRestoreFailed &&
                this.dependencies.directoryCache.get(ownerId, dir) === cachedDirectory
            ) {
                this.dependencies.directoryCache.delete(ownerId, dir);
            }

            if (!(error instanceof ApiError)) {
                DefaultFtpFacade.LOGGER.warn({
                    event: backgroundFailed,
                    message: "Directory watcher failed",
                    context: `User: ${ownerId}`,
                    error
                });
            }
        }

        if (this.dependencies.directoryCache.has(ownerId, dir)) {
            setTimeout(() => this.checkDirectory(ownerId, dir), ftpDirectoryCheckTimeout);
            return;
        }

        this.watchedDirectories.delete(DefaultFtpFacade.getDirectoryKey(ownerId, dir));
    }

    private async moveCachedDirectory(ownerId: string, sourceKey: string, destinationKey: string): Promise<void> {
        const bufferMap = this.dependencies.memoryCache.get(ownerId, sourceKey);
        const directory = this.dependencies.directoryCache.get(ownerId, sourceKey);
        const sourceJobKey = DefaultFtpFacade.getDirectoryKey(ownerId, sourceKey);
        const names = [...(this.thumbnailJobs.get(sourceJobKey)?.keys() ?? [])];
        this.dependencies.memoryCache.delete(ownerId, sourceKey);
        this.dependencies.directoryCache.delete(ownerId, sourceKey);
        this.thumbnailJobs.delete(sourceJobKey);
        if (bufferMap !== undefined && !this.dependencies.memoryCache.has(ownerId, destinationKey)) {
            this.dependencies.memoryCache.set(ownerId, destinationKey, bufferMap);
        }

        if (directory !== undefined) {
            await this.watchDirectory({
                dir: destinationKey,
                authUser: { id: ownerId },
                hash: directory.hash
            });

            if (names.length) {
                this.queueThumbnails({
                    dir: destinationKey,
                    names,
                    authUser: { id: ownerId }
                });
            }
        }
    }

    private static getDirectoryKey(ownerId: string, dir: string): string {
        return JSON.stringify([ownerId, dir]);
    }

    private static hashDirectory(entries: FtpEntrySource[]): string {
        const source = entries
            .map(({ name, size, modifyTime, type }) => `${name}:${size}:${modifyTime}:${type}`)
            .sort()
            .join("|");
        return createHash(DefaultFtpFacade.HASH_ALGORITHM).update(source).digest("hex");
    }
}
