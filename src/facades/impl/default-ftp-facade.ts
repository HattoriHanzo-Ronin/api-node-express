import type { ServerResponse } from "node:http";
import type { UploadedFile } from "../../types/middlewares/middlewares.js";
import type { FtpDownloadStream } from "../../types/ftp/default-ftp-service.js";
import type FtpFacade from "../ftp-facade.js";
import type { FtpOperationCreate, FtpOperationCreated } from "../../types/ftp-operations/ftp-operations-facade.js";
import type { FtpEntrySource } from "../../types/ftp/ftp-mapper.js";
import type {
    FtpMediaParams,
    FtpDirectoryParams,
    FtpDirectoryListParams,
    FtpDeleteParams,
    FtpCopyPlan,
    FtpEntry,
    FtpMovePending,
    FtpMoveRollbackItem,
    FtpOwnerParams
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
    FtpRollbackUploadParams,
    FtpRecoverOperationParams,
    FtpCopyTrackingParams,
    FtpCopyTrackingCallbacks,
    FtpCopyCleanupParams,
    FtpCopyFailureContext,
    FtpNotificationParams,
    FtpThumbnailFetchParams,
    FtpThumbnailQueueParams,
    FtpThumbnailSyncParams,
    FtpWatchDirectoryParams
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
import { API_ERROR } from "../../config/errors.js";
import { LOG_EVENT } from "../../config/log-events.js";
import ApiError from "../../utils/error/api-error.js";
import Logger from "../../utils/logger/logger.js";
import { PATH_SCHEMA } from "../../schemas/common/dir-schema.js";
import { ENV } from "../../config/environment.js";

const { sftpOperationCompleted, backgroundFailed } = LOG_EVENT;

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
    private readonly thumbnailJobs = new Map<string, Set<string>>();
    private readonly watchedDirectories = new Set<string>();
    private readonly activeUploads = new Map<string, string>();
    private readonly activeCopies = new Map<string, Promise<void>>();
    private readonly copyRecoveries = new Map<string, Promise<void>>();
    private readonly activeDeletes = new Map<string, Promise<void>>();
    private readonly deleteRecoveries = new Map<string, Promise<void>>();
    private readonly uploadOperations = new Map<string, { id: string; ownerId: string }>();
    private readonly uploadRollbacks = new Map<string, Promise<void>>();
    private readonly uploadRecoveries = new Map<string, Promise<void>>();
    private readonly completingUploads = new Set<string>();

    constructor(private readonly dependencies: FtpFacadeDependencies<Transaction>) {}

    async dir({ dir, authUser, thumbnail }: FtpFacadeDirectoryParams) {
        return this.listDirectory({ dir, authUser, thumbnail });
    }

    async streamMedia({ id, range, method, stream }: FtpMediaParams<ServerResponse>) {
        await this.dependencies.ftpService.streamMedia({ id, range, method, stream });
    }

    async getThumbnail({ dir, name, authUser }: FtpThumbnailParams) {
        let bufferMap = this.dependencies.memoryCache.get(authUser.id, dir);
        if (!bufferMap) {
            await this.dir({ dir, authUser, thumbnail: true });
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

    async makeDir({ dir, name, authUser }: FtpFacadeMakeDirParams) {
        await this.dependencies.ftpService.makeDir({ dir, name, authUser });
        const result = await this.dir({ dir, authUser });
        this.notify({ authUser, dir, version: result.hash });
        return result;
    }

    async copy({ dir, entries, destination, authUser }: FtpFacadeMoveParams) {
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
                onPrepared: async ({ plans: [first, ...rest] }) => {
                    ApiError.handle([
                        {
                            condition: !first,
                            message: "No hay elementos para copiar",
                            apiError: API_ERROR.ftpCopyFailed
                        }
                    ]);
                    const toItem = ({ sourcePath, destinationPath }: FtpCopyPlan) => ({
                        source_path: sourcePath,
                        destination_path: destinationPath
                    });
                    const requested: FtpOperationCreate<Transaction>["items"] = [toItem(first!), ...rest.map(toItem)];
                    operation = await this.dependencies.tx(async (clientTx) => {
                        const created = await this.dependencies.ftpOperationsFacade.create({
                            clientTx,
                            operation: { user_id: authUser.id, type: FTP_OPERATION_TYPE.copy },
                            items: requested
                        });
                        const items = new Map(created.items.map((item) => [item.destination_path, item]));
                        const ordered = requested.map(({ destination_path }) => {
                            const item = items.get(destination_path);
                            ApiError.handle([
                                {
                                    condition: !item,
                                    message: "No se encontró el elemento de la copia",
                                    apiError: API_ERROR.ftpCopyFailed
                                }
                            ]);
                            return item!;
                        });
                        tracking = this.trackCopy({ id: created.id, items: ordered, authUser });
                        activeId = created.id;
                        this.activeCopies.set(activeId, finished.promise);
                        return created;
                    });
                },
                onStart: async (entry) => tracking?.onStart(entry),
                onApplied: async (entry) => tracking?.onApplied(entry),
                onFailure: async (failure) => {
                    if (operation && tracking) {
                        await tracking.onFailure(failure);
                    }

                    this.throwCopyFailure({ ...failure, ownerId: authUser.id });
                },
                onComplete: async () => {
                    this.clearDirectoryCache(authUser.id, destination);
                    result = await this.dir({ dir: destination, authUser });
                    this.notify({ authUser, dir: destination, version: result.hash });
                    if (operation) {
                        await this.dependencies.ftpOperationsFacade.updateStatus({
                            id: operation.id,
                            status: FTP_OPERATION_STATUS.completed
                        });
                    }
                }
            });
            DefaultFtpFacade.LOGGER.info({
                event: sftpOperationCompleted,
                message: "SFTP operation completed",
                context: `User: ${authUser.id}\nOperation: copy${activeId ? `\nOperation ID: ${activeId}` : ""}\nDuration: ${performance.now() - started} ms`
            });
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

    async move({ dir, entries, destination, authUser }: FtpFacadeMoveParams) {
        const started = performance.now();
        let result!: FtpMoveResponse;
        let pendingId: string | undefined;
        let pendingMove: FtpMovePending | undefined;
        let copyCompleted = false;
        const copied: FtpMoveRollbackItem[] = [];
        const movedDirectories: { source: string; destination: string }[] = [];
        const onEntry = async (entry: FtpEntry, newName: string) => {
            if (entry.type === directoryType) {
                movedDirectories.push({
                    source: path.posix.join(dir, entry.name),
                    destination: path.posix.join(destination, newName)
                });
                await this.moveCachedDirectory(
                    authUser.id,
                    path.posix.join(dir, entry.name),
                    path.posix.join(destination, newName)
                );
            }
        };
        const onComplete = async () => {
            this.clearDirectoryCache(authUser.id, dir);
            this.clearDirectoryCache(authUser.id, destination);
            const [origin, target] = await Promise.all([
                this.dir({ dir, authUser }),
                this.dir({ dir: destination, authUser })
            ]);
            this.notify({ authUser, dir, version: origin.hash });
            this.notify({ authUser, dir: destination, version: target.hash });
            result = { origin, destination: target };
        };
        try {
            const pending = await this.dependencies.ftpService.move({
                dir,
                entries,
                destination,
                authUser,
                onEntry,
                onComplete
            });
            if (pending) {
                pendingMove = pending;
                pendingId = pending.id;
                const copiedNames = new Map<string, string>();
                await this.dependencies.ftpService.copy({
                    dir,
                    entries: pending.entries,
                    destination,
                    authUser,
                    operationId: pending.id,
                    onEntry: async (entry, newName) => {
                        copiedNames.set(entry.name, newName);
                        copied.push({
                            sourcePath: path.posix.join(dir, entry.name),
                            destinationPath: path.posix.join(destination, newName),
                            type: entry.type,
                            copied: true
                        });
                    }
                });
                copyCompleted = true;
                await this.dependencies.ftpService.delete({
                    dir,
                    entries: pending.entries,
                    authUser,
                    operationId: pending.id,
                    onEntry: async (entry) => {
                        await onEntry(entry, copiedNames.get(entry.name)!);
                    },
                    onComplete
                });
                await this.dependencies.ftpService.finishMove({ id: pending.id, authUser, rollback: false });
                pendingId = undefined;
            }

            DefaultFtpFacade.LOGGER.info({
                event: sftpOperationCompleted,
                message: "SFTP operation completed",
                context: `User: ${authUser.id}\nOperation: move\nDuration: ${performance.now() - started} ms`
            });
            return result;
        } catch (error) {
            if (pendingId) {
                try {
                    await this.dependencies.ftpService.finishMove({
                        id: pendingId,
                        authUser,
                        rollback: true,
                        copied: copyCompleted ? copied : []
                    });
                } catch (rollbackError) {
                    DefaultFtpFacade.LOGGER.warn({
                        event: backgroundFailed,
                        message: "SFTP move rollback failed",
                        context: `User: ${authUser.id}\nOperation: ${pendingId}`,
                        error: rollbackError
                    });
                }
            }

            this.clearDirectoryCache(authUser.id, dir);
            this.clearDirectoryCache(authUser.id, destination);
            for (const moved of movedDirectories) {
                this.clearDirectoryCache(authUser.id, moved.source);
                this.clearDirectoryCache(authUser.id, moved.destination);
            }
            if (pendingMove) {
                throw new ApiError({
                    message: "Error al mover los archivos",
                    apiError: API_ERROR.ftpMoveFailed,
                    cause: error
                });
            }

            throw error;
        }
    }

    async rename({ dir, entry, newName, authUser }: FtpFacadeRenameParams) {
        const renamedEntry = await this.dependencies.ftpService.rename({ dir, entry, newName, authUser });
        if (entry.type === directoryType) {
            await this.moveCachedDirectory(
                authUser.id,
                path.posix.join(dir, entry.name),
                path.posix.join(dir, renamedEntry.name)
            );
        }

        const result = await this.dir({ dir, authUser });
        this.notify({ authUser, dir, version: result.hash });
        return result;
    }

    async createUpload({ dir, entries, authUser }: FtpFacadeCreateUploadParams) {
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
                    const toItem = (name: string) => ({
                        source_path: null,
                        destination_path: path.posix.join(dir, name)
                    });
                    const operation = await this.dependencies.tx((clientTx) => {
                        return this.dependencies.ftpOperationsFacade.create({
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
                                destination_path: destination
                            });
                            await this.dependencies.ftpOperationsFacade.updateItemStatus({
                                id,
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

    async completeUpload({ id, authUser }: FtpFacadeTransferParams) {
        let completing = false;
        try {
            return await this.dependencies.ftpService.completeUpload({
                id,
                authUser,
                onComplete: async ({
                    dir,
                    onConnectionFailure
                }: Pick<FtpDirectoryListParams, "dir" | "onConnectionFailure">) => {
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
                    const result = await this.listDirectory({ dir, authUser, onConnectionFailure });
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

    async createDownload({ dir, entries, authUser }: FtpFacadeEntriesParams) {
        return this.dependencies.ftpService.createDownload({ dir, entries, authUser });
    }

    async downloadEntry({ id, entryPath, offset, authUser, stream }: FtpFacadeDownloadParams<FtpDownloadStream>) {
        await this.dependencies.ftpService.download({ id, entryPath, offset, authUser, stream });
    }

    async delete({ dir, entries, authUser }: FtpFacadeEntriesParams) {
        const started = performance.now();
        const [first, ...rest] = entries;
        ApiError.handle([
            { condition: !first, message: "No hay elementos para borrar", apiError: API_ERROR.ftpDeleteFailed }
        ]);
        const toItem = ({ name }: FtpEntry) => ({ source_path: path.posix.join(dir, name), destination_path: null });
        let createdId: string | undefined;
        const finished = Promise.withResolvers<void>();
        let operation;
        try {
            operation = await this.dependencies.tx(async (clientTx) => {
                const created = await this.dependencies.ftpOperationsFacade.create({
                    clientTx,
                    operation: { user_id: authUser.id, type: FTP_OPERATION_TYPE.delete },
                    items: [toItem(first!), ...rest.map(toItem)]
                });
                createdId = created.id;
                this.activeDeletes.set(created.id, finished.promise);
                return created;
            });
        } catch (error) {
            if (createdId) {
                this.activeDeletes.delete(createdId);
            }

            finished.resolve();
            throw error;
        }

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
                ...this.deleteItemCallbacks({ dir, authUser, items: operation.items }),
                onComplete: async () => {
                    deleted = true;
                    await this.dependencies.ftpOperationsFacade.updateStatus({
                        id: operation.id,
                        status: FTP_OPERATION_STATUS.completed
                    });
                    this.clearDirectoryCache(authUser.id, dir);
                    result = await this.dir({ dir, authUser });
                    this.notify({ authUser, dir, version: result.hash });
                }
            });
            DefaultFtpFacade.LOGGER.info({
                event: sftpOperationCompleted,
                message: "SFTP operation completed",
                context: `User: ${authUser.id}\nOperation: delete\nOperation ID: ${operation.id}\nDuration: ${performance.now() - started} ms`
            });
            return result;
        } catch (error) {
            this.clearDirectoryCache(authUser.id, dir);
            if (deleted) {
                throw error;
            }

            if (connectionLost) {
                DefaultFtpFacade.LOGGER.error({
                    event: LOG_EVENT.sftpOperationFailed,
                    message: "SFTP delete connection closed",
                    context: `User: ${authUser.id}\nOperation: ${operation.id}`,
                    error
                });
                throw new ApiError({
                    message: "Servidor desconectado",
                    apiError: API_ERROR.ftpDeleteInterrupted,
                    cause: error
                });
            }

            await this.recordDeleteFailure({ id: operation.id, ownerId: authUser.id });
            throw error;
        } finally {
            this.activeDeletes.delete(operation.id);
            finished.resolve();
        }
    }

    /**
     * Resumes pending deletions after the user's pools become available
     *
     * @param params.ownerId User identifier
     */
    async recoverDeletes({ ownerId }: FtpOwnerParams): Promise<void> {
        const previous = this.deleteRecoveries.get(ownerId) ?? Promise.resolve();
        const recovery = previous.then(() => this.resumeDeletes({ ownerId }));
        this.deleteRecoveries.set(ownerId, recovery);
        try {
            await recovery;
        } finally {
            if (this.deleteRecoveries.get(ownerId) === recovery) {
                this.deleteRecoveries.delete(ownerId);
            }
        }
    }

    /**
     * Cleans up interrupted uploads after the user's pools become available
     *
     * @param params.ownerId User identifier
     */
    async recoverUploads({ ownerId }: FtpOwnerParams): Promise<void> {
        const previous = this.uploadRecoveries.get(ownerId) ?? Promise.resolve();
        const recovery = previous.then(() => this.resumeUploads({ ownerId }));
        this.uploadRecoveries.set(ownerId, recovery);
        try {
            await recovery;
        } finally {
            if (this.uploadRecoveries.get(ownerId) === recovery) {
                this.uploadRecoveries.delete(ownerId);
            }
        }
    }

    /**
     * Resumes pending copies after the user's pools become available
     *
     * @param params.ownerId User identifier
     */
    async recoverCopies({ ownerId }: FtpOwnerParams): Promise<void> {
        const previous = this.copyRecoveries.get(ownerId) ?? Promise.resolve();
        const recovery = previous.then(() => this.resumeCopies({ ownerId }));
        this.copyRecoveries.set(ownerId, recovery);
        try {
            await recovery;
        } finally {
            if (this.copyRecoveries.get(ownerId) === recovery) {
                this.copyRecoveries.delete(ownerId);
            }
        }
    }

    private async listDirectory({
        dir,
        authUser,
        thumbnail,
        onConnectionFailure
    }: FtpDirectoryListParams): Promise<FtpDirectoryResponse> {
        const source = await this.dependencies.ftpService.dir({
            dir,
            authUser,
            thumbnail,
            ...(onConnectionFailure ? { onConnectionFailure } : {})
        });

        const result = this.dependencies.ftpMapper.entriesFromSource(source);
        this.syncThumbnails({ dir, entries: result, authUser });
        const hash = await this.watchDirectory({ dir, authUser, entries: result });
        return { hash, data: this.dependencies.ftpMapper.entriesToDomain(result) };
    }

    private async resumeCopies({ ownerId }: FtpOwnerParams): Promise<void> {
        try {
            const operations = await this.dependencies.ftpOperationsFacade.getAll({
                userId: ownerId,
                statuses: [FTP_OPERATION_STATUS.pending, FTP_OPERATION_STATUS.rollingBack]
            });
            for (const { id, type, parent_id } of operations) {
                if (type !== FTP_OPERATION_TYPE.copy || parent_id !== null) {
                    continue;
                }

                await this.activeCopies.get(id);
                const operation = await this.dependencies.ftpOperationsFacade.getById({ id });
                if (
                    operation &&
                    (operation.status === FTP_OPERATION_STATUS.pending ||
                        operation.status === FTP_OPERATION_STATUS.rollingBack)
                ) {
                    await this.recoverCopy({ operation, authUser: { id: ownerId } });
                }
            }
        } catch (error) {
            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "SFTP copy recovery could not be started",
                context: `User: ${ownerId}`,
                error
            });
        }
    }

    private async recoverCopy({ operation, authUser }: FtpRecoverOperationParams): Promise<void> {
        const started = performance.now();
        const { id, items, status } = operation;
        let connectionLost = false;
        try {
            if (status === FTP_OPERATION_STATUS.rollingBack) {
                await this.cleanupCopy({ id, items, authUser });
            } else {
                const remaining = items.filter(({ status }) => status !== FTP_OPERATION_ITEM_STATUS.applied);
                const [first] = remaining;
                if (first) {
                    ApiError.handle([
                        {
                            condition: remaining.some(
                                ({ source_path, destination_path }) =>
                                    !PATH_SCHEMA.safeParse(source_path).success ||
                                    !PATH_SCHEMA.safeParse(destination_path).success
                            ),
                            message: "La copia contiene una ruta no válida",
                            apiError: API_ERROR.ftpCopyFailed
                        }
                    ]);
                    const dir = path.posix.dirname(first.source_path!);
                    const destination = path.posix.dirname(first.destination_path!);
                    ApiError.handle([
                        {
                            condition: remaining.some(
                                ({ source_path, destination_path }) =>
                                    path.posix.dirname(source_path!) !== dir ||
                                    path.posix.dirname(destination_path!) !== destination
                            ),
                            message: "Los elementos de la copia no comparten origen y destino",
                            apiError: API_ERROR.ftpCopyFailed
                        }
                    ]);
                    const source = await this.dependencies.ftpService.dir({
                        dir,
                        authUser,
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
                        recoveryTargets: remaining.map(({ destination_path, status }) => ({
                            destinationPath: destination_path!,
                            partial: status === FTP_OPERATION_ITEM_STATUS.applying
                        })),
                        ...this.trackCopy({ id, items: remaining, authUser, recovering: true }),
                        onComplete: async () => {
                            this.clearDirectoryCache(authUser.id, destination);
                            const result = await this.listDirectory({ dir: destination, authUser });
                            this.notify({ authUser, dir: destination, version: result.hash });
                        }
                    });
                }

                await this.dependencies.ftpOperationsFacade.updateStatus({
                    id,
                    status: FTP_OPERATION_STATUS.completed
                });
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
                        await this.cleanupCopy({ id, items: current.items, authUser });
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
        const started = new Set<number>();
        return {
            onStart: async ({ index, destinationPath }) => {
                const { id } = items[index];
                await this.dependencies.ftpOperationsFacade.updateItemDestination({
                    id,
                    destination_path: destinationPath
                });
                await this.dependencies.ftpOperationsFacade.updateItemStatus({
                    id,
                    status: FTP_OPERATION_ITEM_STATUS.applying
                });
                started.add(index);
            },
            onApplied: async ({ index }) => {
                await this.dependencies.ftpOperationsFacade.updateItemStatus({
                    id: items[index].id,
                    status: FTP_OPERATION_ITEM_STATUS.applied
                });
            },
            onFailure: async (failure) => {
                if (!failure.connectionLost) {
                    let recorded = true;
                    try {
                        await this.dependencies.ftpOperationsFacade.updateStatus({
                            id,
                            status: FTP_OPERATION_STATUS.rollingBack
                        });
                        for (const index of started) {
                            await this.dependencies.ftpOperationsFacade.updateItemStatus({
                                id: items[index].id,
                                status: FTP_OPERATION_ITEM_STATUS.restoring
                            });
                        }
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
                            for (const index of started) {
                                await this.dependencies.ftpOperationsFacade.updateItemStatus({
                                    id: items[index].id,
                                    status: FTP_OPERATION_ITEM_STATUS.restored
                                });
                            }
                        }

                        if (recorded && !failure.connectionLost && (!recovering || !cleaned)) {
                            await this.dependencies.ftpOperationsFacade.updateStatus({
                                id,
                                status: FTP_OPERATION_STATUS.failed
                            });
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

                this.throwCopyFailure({ ...failure, ownerId: authUser.id, id });
            }
        };
    }

    private async cleanupCopy({ id, items, authUser }: FtpCopyCleanupParams): Promise<void> {
        const targets = new Map<string, Map<string, string>>();
        for (const { id, destination_path, status } of items) {
            if (status === FTP_OPERATION_ITEM_STATUS.pending || status === FTP_OPERATION_ITEM_STATUS.restored) {
                continue;
            }

            const destination = PATH_SCHEMA.parse(destination_path);
            const dir = path.posix.dirname(destination);
            const ids = targets.get(dir) ?? new Map<string, string>();
            ids.set(path.posix.basename(destination), id);
            targets.set(dir, ids);
        }

        for (const [dir, ids] of targets) {
            await this.dependencies.ftpService.delete({
                dir,
                entries: [...ids.keys()].map((name) => ({ name })),
                authUser,
                recovery: true,
                onStart: async ({ name }) => {
                    await this.dependencies.ftpOperationsFacade.updateItemStatus({
                        id: ids.get(name)!,
                        status: FTP_OPERATION_ITEM_STATUS.restoring
                    });
                },
                onApplied: async ({ name }) => {
                    await this.dependencies.ftpOperationsFacade.updateItemStatus({
                        id: ids.get(name)!,
                        status: FTP_OPERATION_ITEM_STATUS.restored
                    });
                }
            });
        }

        await this.dependencies.ftpOperationsFacade.updateStatus({ id, status: FTP_OPERATION_STATUS.failed });
    }

    private throwCopyFailure({ error, connectionLost, ownerId, id }: FtpCopyFailureContext): never {
        DefaultFtpFacade.LOGGER.error({
            event: LOG_EVENT.sftpOperationFailed,
            message: connectionLost ? "SFTP copy connection closed" : "SFTP copy failed",
            context: `User: ${ownerId}${id ? `\nOperation: ${id}` : ""}`,
            error
        });
        throw new ApiError({
            message: connectionLost && id ? "Servidor desconectado" : "Error al copiar los archivos",
            apiError: connectionLost && id ? API_ERROR.ftpCopyInterrupted : API_ERROR.ftpCopyFailed,
            cause: error
        });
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
                        context: `User: ${authUser.id}\nTransfer: ${id}`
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

    private async resumeUploads({ ownerId }: FtpOwnerParams): Promise<void> {
        const authUser = { id: ownerId };
        try {
            const operations = await this.dependencies.ftpOperationsFacade.getAll({
                userId: authUser.id,
                statuses: [FTP_OPERATION_STATUS.pending, FTP_OPERATION_STATUS.rollingBack]
            });
            for (const { id, type } of operations) {
                if (type !== FTP_OPERATION_TYPE.upload) {
                    continue;
                }

                const sessionId = this.activeUploads.get(id);
                if (sessionId) {
                    const rollback = this.uploadRollbacks.get(sessionId);
                    if (!rollback) {
                        continue;
                    }

                    await rollback;
                }

                const operation = await this.dependencies.ftpOperationsFacade.getById({ id });
                if (
                    !operation ||
                    this.activeUploads.has(id) ||
                    (operation.status !== FTP_OPERATION_STATUS.pending &&
                        operation.status !== FTP_OPERATION_STATUS.rollingBack)
                ) {
                    continue;
                }

                const started = performance.now();
                try {
                    await this.dependencies.ftpOperationsFacade.updateStatus({
                        id: operation.id,
                        status: FTP_OPERATION_STATUS.rollingBack
                    });
                    const items = operation.items.filter(
                        ({ status }) =>
                            status !== FTP_OPERATION_ITEM_STATUS.pending &&
                            status !== FTP_OPERATION_ITEM_STATUS.restored
                    );
                    for (const { id, destination_path } of items) {
                        ApiError.handle([
                            {
                                condition: !PATH_SCHEMA.safeParse(destination_path).success,
                                message: "La subida contiene un destino no válido",
                                apiError: API_ERROR.ftpUploadFailed
                            }
                        ]);
                        const destination = destination_path!;
                        await this.dependencies.ftpService.delete({
                            dir: path.posix.dirname(destination),
                            entries: [{ name: path.posix.basename(destination) }],
                            authUser,
                            recovery: true,
                            onStart: async () => {
                                await this.dependencies.ftpOperationsFacade.updateItemStatus({
                                    id,
                                    status: FTP_OPERATION_ITEM_STATUS.restoring
                                });
                            },
                            onApplied: async () => {
                                await this.dependencies.ftpOperationsFacade.updateItemStatus({
                                    id,
                                    status: FTP_OPERATION_ITEM_STATUS.restored
                                });
                            }
                        });
                    }

                    await this.dependencies.ftpOperationsFacade.updateStatus({
                        id: operation.id,
                        status: FTP_OPERATION_STATUS.failed
                    });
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
        } catch (error) {
            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "SFTP operation recovery could not be started",
                context: `User: ${authUser.id}`,
                error
            });
        }
    }

    private async resumeDeletes({ ownerId }: FtpOwnerParams): Promise<void> {
        try {
            const operations = await this.dependencies.ftpOperationsFacade.getAll({
                userId: ownerId,
                statuses: [FTP_OPERATION_STATUS.pending]
            });
            for (const operation of operations) {
                if (operation.type !== FTP_OPERATION_TYPE.delete || operation.parent_id !== null) {
                    continue;
                }

                await this.activeDeletes.get(operation.id);
                const pending = await this.dependencies.ftpOperationsFacade.getById({ id: operation.id });
                if (pending?.status !== FTP_OPERATION_STATUS.pending) {
                    continue;
                }

                await this.recoverDelete({ operation: pending, authUser: { id: ownerId } });
            }
        } catch (error) {
            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "SFTP delete recovery could not be started",
                context: `User: ${ownerId}`,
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
                await this.recordDeleteFailure({ id: operation.id, ownerId: authUser.id });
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
    }: FtpDirectoryParams & Pick<FtpOperationCreated, "items">): Pick<
        FtpDeleteParams,
        "onStart" | "onEntry" | "onApplied"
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

    private async recordDeleteFailure({ id, ownerId }: FtpOwnerParams & { id: string }): Promise<void> {
        try {
            await this.dependencies.ftpOperationsFacade.updateStatus({ id, status: FTP_OPERATION_STATUS.failed });
        } catch (error) {
            DefaultFtpFacade.LOGGER.warn({
                event: backgroundFailed,
                message: "Failed to record SFTP delete outcome",
                context: `User: ${ownerId}\nOperation: ${id}`,
                error
            });
        }
    }

    private clearDirectoryCache(ownerId: string, dir: string): void {
        this.dependencies.memoryCache.delete(ownerId, dir);
        this.dependencies.directoryCache.delete(ownerId, dir);
        this.thumbnailJobs.delete(DefaultFtpFacade.getDirectoryKey(ownerId, dir));
    }

    private notify({ authUser, dir, version }: FtpNotificationParams): void {
        const relativeDir = dir === "." ? " " : dir;
        this.dependencies.socketSessionsFacade.notify({
            entity: SOCKET_ENTITY.ftp,
            data: { dir: relativeDir, version },
            ownerId: authUser.id
        });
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
        const thumbnailJobs = this.thumbnailJobs.get(jobKey) ?? new Set();
        const nameSet = new Set(names);
        for (const name of thumbnailJobs) {
            if (!nameSet.has(name)) {
                thumbnailJobs.delete(name);
            }
        }

        if (!thumbnailJobs.size) {
            this.thumbnailJobs.delete(jobKey);
        }

        this.queueThumbnails({ dir, names: missingNames, authUser, thumbnailJobs });
    }

    private queueThumbnails({ dir, names, authUser, thumbnailJobs = new Set() }: FtpThumbnailQueueParams): void {
        const pendingNames = names.filter((name) => !thumbnailJobs.has(name));
        if (!pendingNames.length) {
            return;
        }

        const jobKey = DefaultFtpFacade.getDirectoryKey(authUser.id, dir);
        pendingNames.forEach((name) => thumbnailJobs.add(name));
        this.thumbnailJobs.set(jobKey, thumbnailJobs);
        void this.getThumbnails({ dir, names: pendingNames, authUser, jobKey });
    }

    private async getThumbnails({ dir, names, authUser, jobKey }: FtpThumbnailFetchParams): Promise<void> {
        try {
            await this.dependencies.ftpService.getThumbnails({
                dir,
                names,
                authUser,
                callback: async ({ name, thumbnail }) => {
                    const thumbnailJobs = this.thumbnailJobs.get(jobKey);
                    if (!thumbnailJobs?.delete(name)) {
                        return;
                    }

                    const cachedBufferMap = this.dependencies.memoryCache.get(authUser.id, dir);
                    if (cachedBufferMap) {
                        const bufferMap = new Map(cachedBufferMap);
                        bufferMap.set(name, thumbnail);
                        this.dependencies.memoryCache.set(authUser.id, dir, bufferMap);
                    }

                    if (!thumbnailJobs.size) {
                        this.thumbnailJobs.delete(jobKey);
                    }
                }
            });
        } catch (error) {
            if (!(error instanceof ApiError)) {
                DefaultFtpFacade.LOGGER.error({
                    event: backgroundFailed,
                    message: "Thumbnail background task failed",
                    context: `User: ${authUser.id}`,
                    error
                });
            }
            const thumbnailJobs = this.thumbnailJobs.get(jobKey);
            names.forEach((name) => thumbnailJobs?.delete(name));
            if (!thumbnailJobs?.size) {
                this.thumbnailJobs.delete(jobKey);
            }
        }
    }

    private async watchDirectory({ dir, authUser, entries, hash }: FtpWatchDirectoryParams): Promise<string> {
        const ownerId = authUser.id;
        const watcherKey = DefaultFtpFacade.getDirectoryKey(ownerId, dir);
        const directoryHash = hash ?? DefaultFtpFacade.hashDirectory(entries!);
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
        const names = [...(this.thumbnailJobs.get(sourceJobKey) ?? [])];
        this.dependencies.memoryCache.delete(ownerId, sourceKey);
        this.dependencies.directoryCache.delete(ownerId, sourceKey);
        this.thumbnailJobs.delete(sourceJobKey);
        if (bufferMap !== undefined) {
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
