import type { Role } from "../../src/types/user-roles/user-roles-model.js";
import type {
    FtpCopyFailure,
    FtpEntry,
    FtpThumbnailsParams,
    FtpUploadRollbackResult
} from "../../src/types/ftp/ftp-service.js";
import type { FtpFacadeDependencies } from "../../src/types/ftp/default-ftp-facade.js";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ApiError from "../../src/utils/error/api-error.js";
import Logger from "../../src/utils/logger/logger.js";
import MemoryCache from "../../src/utils/cache/impl/memory-cache.js";
import DirectoryCache from "../../src/utils/cache/impl/directory-cache.js";
import FtpFacade from "../../src/facades/impl/default-ftp-facade.js";
import FTP_QUEUE_CONTEXT from "../../src/utils/connection/ftp/manager/ftp-queue-context.js";
import FtpMapper from "../../src/mappers/impl/default-ftp-mapper.js";

vi.mock("../../src/utils/logger/logger.js", () => ({
    default: class Logger {
        static getLogger(): Logger {
            return new Logger();
        }

        debug(): void {}
        info(): void {}
        warn(): void {}
        error(): void {}
    }
}));

vi.mock("../../src/config/environment.js", () => {
    return {
        default: {
            memoryCacheMaxSize: 2 * 1024 ** 3,
            memoryCacheMaxSizePerOwner: 400 * 1024 ** 2,
            memoryCacheInactivityTimeout: 10 * 60 * 1000,
            directoryCacheInactivityTimeout: 10 * 60 * 1000,
            ftpDirectoryCheckTimeout: 5000,
            logCleanupWeekday: 1,
            logCleanupHour: 0
        }
    };
});

const createFtpServiceMock = () => {
    return {
        dir: vi.fn(),
        isSessionActive: vi.fn(() => true),
        getThumbnails: vi.fn(),
        streamMedia: vi.fn(),
        makeDir: vi.fn(),
        move: vi.fn(),
        finishMove: vi.fn(),
        restoreMove: vi.fn(),
        withMoveReservation: vi.fn(async ({ execute }) => execute()),
        copy: vi.fn(),
        rename: vi.fn(),
        createUpload: vi.fn(),
        rollbackUpload: vi.fn(),
        upload: vi.fn(),
        completeUpload: vi.fn(),
        cancelTransfer: vi.fn(),
        createDownload: vi.fn(),
        download: vi.fn(),
        delete: vi.fn()
    };
};
const createSocketMock = () => ({ notify: vi.fn() });

describe("FtpFacade", () => {
    let ftpService: ReturnType<typeof createFtpServiceMock>;
    let memoryCache: MemoryCache;
    let directoryCache: DirectoryCache;
    let socketSessionsFacade: ReturnType<typeof createSocketMock>;
    let ftpOperationsFacade: {
        persistQueued: ReturnType<typeof vi.fn>;
        create: ReturnType<typeof vi.fn>;
        updateItemDestination: ReturnType<typeof vi.fn>;
        updateItemStatus: ReturnType<typeof vi.fn>;
        updateStatus: ReturnType<typeof vi.fn>;
        updateStatusInTransaction: ReturnType<typeof vi.fn>;
        getAll: ReturnType<typeof vi.fn>;
        getById: ReturnType<typeof vi.fn>;
        splitMove: ReturnType<typeof vi.fn>;
        startMoveDelete: ReturnType<typeof vi.fn>;
    };
    let ftpFacade: FtpFacade;

    beforeEach(() => {
        vi.useFakeTimers();
        ftpService = createFtpServiceMock();
        ftpService.dir.mockResolvedValue([]);
        ftpService.getThumbnails.mockResolvedValue(undefined);
        memoryCache = new MemoryCache();
        directoryCache = new DirectoryCache();
        socketSessionsFacade = createSocketMock();
        ftpOperationsFacade = {
            persistQueued: vi.fn(({ persist }) => persist()),
            create: vi.fn(async ({ items }) => {
                return {
                    id: "operation-id",
                    parent_id: null,
                    items: items.map((item: object, index: number) => ({ ...item, id: `item-${index}` }))
                };
            }),
            updateItemDestination: vi.fn(),
            updateItemStatus: vi.fn(),
            updateStatus: vi.fn(),
            updateStatusInTransaction: vi.fn(),
            getAll: vi.fn().mockResolvedValue([]),
            getById: vi.fn(),
            splitMove: vi.fn().mockResolvedValue({ move: { id: "compound-id" }, copy: { id: "copy-id" } }),
            startMoveDelete: vi.fn().mockResolvedValue({ id: "delete-id" })
        };
        ftpFacade = new FtpFacade({
            ftpService,
            ftpMapper: FtpMapper,
            memoryCache,
            directoryCache,
            socketSessionsFacade,
            ftpOperationsFacade,
            tx: async (callback: (transaction: object) => unknown) => callback({})
        } as unknown as FtpFacadeDependencies);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe("queued operations", () => {
        it("lists a directory without persisting the wait for an interactive connection", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            ftpService.dir.mockImplementation(async () => {
                await FTP_QUEUE_CONTEXT.getStore()?.onWait();
                return [];
            });

            await expect(ftpFacade.dir({ dir: ".", authUser })).resolves.toEqual({
                hash: expect.any(String),
                data: []
            });
            expect(ftpOperationsFacade.persistQueued).not.toHaveBeenCalled();
        });

        it("returns a generic error when a queued mkdir cannot be persisted", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            ftpOperationsFacade.persistQueued.mockRejectedValue(
                new ApiError({
                    message: "No se pudo registrar la operación en cola",
                    apiError: "FTP_QUEUE_PERSISTENCE_FAILED"
                })
            );
            ftpService.makeDir.mockImplementation(async () => {
                await FTP_QUEUE_CONTEXT.getStore()?.onWait();
            });

            await expect(ftpFacade.makeDir({ dir: ".", name: "docs", authUser })).rejects.toMatchObject({
                code: "INTERNAL_ERROR",
                message: "Error inesperado",
                status: 500,
                cause: undefined
            });
            expect(ftpOperationsFacade.persistQueued).toHaveBeenCalledOnce();
        });

        it("reuses the same operation when COPY queues after planning", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "a.txt", type: "FILE" }];
            ftpService.copy.mockImplementation(async ({ onPrepared, onStart, onApplied, onComplete }) => {
                await onPrepared({ plans: [{ sourcePath: "source/a.txt", destinationPath: "target/a.txt" }] });
                await FTP_QUEUE_CONTEXT.getStore()?.onWait();
                await onStart({ index: 0, destinationPath: "target/a.txt" });
                await onApplied({ index: 0 });
                await onComplete({});
            });

            await ftpFacade.copy({ dir: "source", entries, destination: "target", authUser });

            expect(ftpOperationsFacade.create).toHaveBeenCalledOnce();
            expect(ftpOperationsFacade.updateStatusInTransaction).toHaveBeenCalledExactlyOnceWith({
                clientTx: {},
                id: "operation-id",
                status: "QUEUED"
            });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenNthCalledWith(1, {
                id: "operation-id",
                status: "PENDING"
            });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenNthCalledWith(2, {
                id: "operation-id",
                status: "COMPLETED"
            });
        });

        it("updates distinct queued copy items in the preparation transaction for a repeated origin", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const entry: FtpEntry = { name: "a.txt", type: "FILE" };
            const plans = [1, 2].map((index) => {
                return {
                    sourcePath: "source/a.txt",
                    destinationPath: `target/a (${index}).txt`
                };
            });
            ftpService.copy.mockImplementation(async ({ onPrepared, onStart, onApplied, onComplete }) => {
                await FTP_QUEUE_CONTEXT.getStore()?.onWait();
                await onPrepared({ plans });
                for (const [index, { destinationPath }] of plans.entries()) {
                    await onStart({ index, destinationPath });
                    await onApplied({ index });
                }

                await onComplete({});
            });

            await ftpFacade.copy({ dir: "source", entries: [entry, entry], destination: "target", authUser });

            expect(ftpOperationsFacade.updateItemDestination).toHaveBeenNthCalledWith(1, {
                clientTx: {},
                id: "item-0",
                destination_path: "target/a (1).txt"
            });
            expect(ftpOperationsFacade.updateItemDestination).toHaveBeenNthCalledWith(2, {
                clientTx: {},
                id: "item-1",
                destination_path: "target/a (2).txt"
            });
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenCalledWith({ id: "item-0", status: "APPLIED" });
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenCalledWith({ id: "item-1", status: "APPLIED" });
        });

        it("propagates a download connection failure without persisting the wait", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "a.txt", type: "FILE" }];
            const error = new Error("connection closed");
            ftpService.createDownload.mockImplementation(async () => {
                await FTP_QUEUE_CONTEXT.getStore()?.onWait();
                throw error;
            });

            await expect(ftpFacade.createDownload({ dir: "files", entries, authUser })).rejects.toBe(error);

            expect(ftpOperationsFacade.create).not.toHaveBeenCalled();
            expect(ftpOperationsFacade.updateStatus).not.toHaveBeenCalled();
        });

        it("reports a queued copy as interrupted before the copy prepares its files", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const cleanup = vi.fn();
            ftpService.copy.mockImplementation(async ({ onFailure }) => {
                const observer = FTP_QUEUE_CONTEXT.getStore();
                await observer?.onWait();
                observer?.onDisconnect();
                await onFailure({
                    error: new Error("connection closed"),
                    connectionLost: true,
                    cleanup,
                    forStartedItems: vi.fn()
                });
            });

            await expect(
                ftpFacade.copy({
                    dir: "source",
                    destination: "target",
                    authUser,
                    entries: [{ name: "file.txt", type: "FILE" }]
                })
            ).rejects.toMatchObject({
                code: "FTP_COPY_INTERRUPTED",
                message: "Servidor desconectado",
                details: [{ message: "La operación se reanudará al reconectar." }]
            });
            expect(ftpOperationsFacade.updateStatus).not.toHaveBeenCalled();
            expect(cleanup).not.toHaveBeenCalled();
        });

        it("reports a disconnected queued mkdir as interrupted and leaves it recoverable", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            ftpService.makeDir.mockImplementation(async () => {
                const observer = FTP_QUEUE_CONTEXT.getStore();
                await observer?.onWait();
                observer?.onDisconnect();
                throw new Error("connection closed");
            });

            await expect(ftpFacade.makeDir({ dir: "files", name: "docs", authUser })).rejects.toMatchObject({
                code: "FTP_MKDIR_INTERRUPTED",
                message: "Servidor desconectado",
                details: [{ message: "La operación se reanudará al reconectar." }]
            });
            expect(ftpOperationsFacade.updateStatus).not.toHaveBeenCalled();
        });

        it("recognizes a queued rename that finished before the API recorded completion", async () => {
            const operation = {
                id: "rename",
                type: "RENAME",
                status: "QUEUED",
                items: [{ id: "item", source_path: "files/a.txt", destination_path: "files/b.txt", status: "APPLYING" }]
            };
            ftpOperationsFacade.getAll.mockResolvedValue([operation]);
            ftpOperationsFacade.getById.mockResolvedValue(operation);
            ftpService.dir.mockResolvedValue([{ name: "b.txt", type: "-", size: 10, modifyTime: 1 }]);

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpService.rename).not.toHaveBeenCalled();
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenCalledExactlyOnceWith({
                clientTx: {},
                id: "item",
                status: "APPLIED"
            });
            expect(ftpOperationsFacade.updateStatusInTransaction).toHaveBeenCalledExactlyOnceWith({
                clientTx: {},
                id: "rename",
                status: "COMPLETED"
            });
            expect(ftpOperationsFacade.updateItemStatus.mock.calls[0][0].clientTx).toBe(
                ftpOperationsFacade.updateStatusInTransaction.mock.calls[0][0].clientTx
            );
        });

        it("recovers a queued delete from its source path", async () => {
            const operation = {
                id: "delete-id",
                type: "DELETE",
                parent_id: null,
                status: "QUEUED",
                items: [{ id: "item-id", source_path: "files/a.txt", destination_path: null, status: "PENDING" }]
            };
            ftpOperationsFacade.getAll.mockResolvedValueOnce([]).mockResolvedValueOnce([operation]);
            ftpOperationsFacade.getById.mockResolvedValue(operation);
            ftpService.dir.mockResolvedValueOnce([{ name: "a.txt", type: "-", size: 10, modifyTime: 1 }]);
            ftpService.delete.mockImplementation(async ({ entries, onStart, onApplied, onComplete }) => {
                await onStart(entries[0]);
                await onApplied(entries[0]);
                await onComplete({ list: async () => [] });
            });

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpOperationsFacade.create).not.toHaveBeenCalled();
            expect(ftpService.delete).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ dir: "files", entries: [{ name: "a.txt", type: "FILE" }] })
            );
            expect(ftpOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
                id: operation.id,
                status: "COMPLETED"
            });
        });

        it("replays persisted mutations in order and discards a listing with no client", async () => {
            const queued = [
                {
                    id: "first",
                    type: "MKDIR",
                    items: [{ id: "item-1", destination_path: "files/first", status: "PENDING" }]
                },
                { id: "list", type: "LIST", items: [] },
                {
                    id: "last",
                    type: "MKDIR",
                    items: [{ id: "item-2", destination_path: "files/last", status: "PENDING" }]
                }
            ].map((operation) => ({ ...operation, status: "QUEUED" }));
            ftpOperationsFacade.getAll.mockResolvedValue(queued);
            ftpOperationsFacade.getById.mockImplementation(({ id }) => queued.find((operation) => operation.id === id));
            ftpService.makeDir.mockImplementation(async ({ name, onApplying }) => onApplying(`files/${name}`));

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpOperationsFacade.getAll).toHaveBeenNthCalledWith(1, {
                userId: "user-id",
                statuses: ["PENDING", "ROLLING_BACK"]
            });
            expect(ftpOperationsFacade.getAll).toHaveBeenNthCalledWith(2, {
                userId: "user-id",
                statuses: ["QUEUED"],
                orderBy: "queue_position"
            });
            expect(ftpService.makeDir.mock.calls.map(([{ name }]) => name)).toEqual(["first", "last"]);
            expect(socketSessionsFacade.notify).toHaveBeenCalledTimes(2);
            expect(ftpOperationsFacade.updateItemDestination).toHaveBeenNthCalledWith(1, {
                id: "item-1",
                destination_path: "files/first",
                status: "APPLYING"
            });
            expect(ftpOperationsFacade.updateStatus.mock.calls.map(([update]) => update)).toEqual([
                { id: "first", status: "COMPLETED" },
                { id: "list", status: "FAILED" },
                { id: "last", status: "COMPLETED" }
            ]);
        });
    });

    describe("read operations", () => {
        it.each([
            ["COPY", false],
            ["COPY", true],
            ["UPLOAD", false],
            ["UPLOAD", true]
        ])("records the outcome of %s cleanup with disconnection=%s", async (type, disconnected) => {
            const operation = {
                id: "operation-id",
                type,
                parent_id: null,
                status: "ROLLING_BACK",
                items: [{ id: "item-id", destination_path: "target/a.txt", status: "APPLYING" }]
            };
            const error = disconnected
                ? new ApiError({ message: "Servidor desconectado", apiError: "FTP_POOL_RESTORE_FAILED", status: 503 })
                : new Error("Permission denied");
            ftpOperationsFacade.getAll.mockResolvedValueOnce([operation]);
            ftpOperationsFacade.getById.mockResolvedValueOnce(operation);
            ftpService.delete.mockRejectedValueOnce(error);

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpService.delete).toHaveBeenCalledOnce();
            const failure = { id: operation.id, status: "FAILED" };
            if (disconnected) {
                expect(ftpOperationsFacade.updateStatus).not.toHaveBeenCalledWith(failure);
            } else {
                expect(ftpOperationsFacade.updateStatus).toHaveBeenLastCalledWith(failure);
            }
        });

        it("cleans saved copy roots in one deletion per directory", async () => {
            const operation = {
                id: "copy-id",
                type: "COPY",
                parent_id: null,
                status: "ROLLING_BACK",
                items: [
                    { id: "first", destination_path: "target/a.txt", status: "APPLIED" },
                    { id: "second", destination_path: "target/photos", status: "APPLYING" },
                    { id: "third", destination_path: "target/b.txt", status: "PENDING" }
                ]
            };
            ftpOperationsFacade.getAll.mockResolvedValue([operation]);
            ftpOperationsFacade.getById.mockResolvedValue(operation);
            ftpService.delete.mockImplementation(async ({ entries, onStart, onApplied }) => {
                for (const entry of entries) {
                    await onStart(entry);
                    await onApplied(entry);
                }
            });

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpService.delete).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    dir: "target",
                    entries: [{ name: "a.txt" }, { name: "photos" }],
                    recovery: true
                })
            );
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenCalledWith({ id: "first", status: "RESTORED" });
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenCalledWith({ id: "second", status: "RESTORED" });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledExactlyOnceWith({
                id: "copy-id",
                status: "FAILED"
            });
        });

        it("resumes a standalone copy with only its unfinished items", async () => {
            const operation = {
                id: "copy-id",
                type: "COPY",
                parent_id: null,
                status: "PENDING",
                items: [
                    { id: "first", source_path: "source/a.txt", destination_path: "target/a.txt", status: "APPLIED" },
                    {
                        id: "second",
                        source_path: "source/b.txt",
                        destination_path: "target/b (1).txt",
                        status: "APPLYING"
                    }
                ]
            };
            ftpOperationsFacade.getAll.mockResolvedValueOnce([
                operation,
                { ...operation, id: "child", parent_id: "move" }
            ]);
            ftpOperationsFacade.getById.mockResolvedValue(operation);
            ftpService.dir.mockResolvedValueOnce([{ name: "b.txt", type: "-", size: 10, modifyTime: 1 }]);
            ftpService.copy.mockImplementation(async ({ onStart, onApplied, onComplete }) => {
                await onStart({ index: 0, destinationPath: "target/b (1).txt" });
                await onApplied({ index: 0 });
                await onComplete({});
            });
            await ftpFacade.recoverOperations({ ownerId: "user-id" });
            expect(ftpService.copy).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    dir: "source",
                    destination: "target",
                    entries: [{ name: "b.txt", type: "FILE" }],
                    recoveryTargets: [{ destinationPath: "target/b (1).txt", partial: true }]
                })
            );
            expect(ftpOperationsFacade.getById).toHaveBeenCalledExactlyOnceWith({ id: "copy-id" });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledExactlyOnceWith({
                id: "copy-id",
                status: "COMPLETED"
            });
        });

        it("resumes pending deletions when the user connects", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const operation = {
                id: "delete-id",
                type: "DELETE",
                parent_id: null,
                status: "PENDING",
                items: [{ id: "item-id", source_path: "files/a.txt", status: "APPLYING" }]
            };
            ftpOperationsFacade.getAll.mockResolvedValue([operation]);
            ftpOperationsFacade.getById.mockResolvedValue(operation);
            ftpService.delete.mockImplementation(async ({ entries, onStart, onApplied }) => {
                await onStart(entries[0]);
                await onApplied(entries[0]);
            });
            await ftpFacade.dir({ dir: "files", authUser });
            expect(ftpService.delete).not.toHaveBeenCalled();
            await ftpFacade.recoverOperations({ ownerId: authUser.id });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledWith({ id: "delete-id", status: "COMPLETED" });
            expect(ftpService.delete).toHaveBeenCalledWith(
                expect.objectContaining({
                    dir: "files",
                    entries: [{ name: "a.txt" }],
                    recovery: true,
                    authUser: { id: authUser.id }
                })
            );
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenNthCalledWith(1, {
                id: "item-id",
                status: "APPLYING"
            });
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenNthCalledWith(2, {
                id: "item-id",
                status: "APPLIED"
            });
        });

        it("skips a deletion that completed after the pending operations were listed", async () => {
            const operation = { id: "delete-id", type: "DELETE", parent_id: null, status: "PENDING" };
            ftpOperationsFacade.getAll.mockResolvedValue([operation]);
            ftpOperationsFacade.getById.mockResolvedValue({ ...operation, status: "COMPLETED" });
            await ftpFacade.recoverOperations({ ownerId: "user-id" });
            expect(ftpService.delete).not.toHaveBeenCalled();
        });
        it("recovers interrupted uploads after the user connects", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const operation = {
                id: "operation-id",
                type: "UPLOAD",
                parent_id: null,
                status: "PENDING",
                items: [{ id: "item-id", destination_path: "files/a.txt", status: "APPLYING" }]
            };
            ftpOperationsFacade.getAll.mockResolvedValue([operation]);
            ftpOperationsFacade.getById.mockResolvedValue(operation);
            ftpService.delete.mockImplementation(async ({ entries, onStart, onApplied }) => {
                await onStart(entries[0]);
                await onApplied(entries[0]);
            });
            await ftpFacade.dir({ dir: "files", authUser });
            expect(ftpService.delete).not.toHaveBeenCalled();
            await ftpFacade.recoverOperations({ ownerId: authUser.id });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledWith({ id: "operation-id", status: "FAILED" });
            expect(ftpService.delete).toHaveBeenCalledWith(
                expect.objectContaining({
                    authUser: { id: authUser.id },
                    dir: "files",
                    entries: [{ name: "a.txt" }],
                    recovery: true
                })
            );
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenNthCalledWith(1, {
                id: "item-id",
                status: "RESTORING"
            });
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenNthCalledWith(2, {
                id: "item-id",
                status: "RESTORED"
            });
        });
        it("reuses the existing watcher when a directory is removed and listed again before its timer fires", async () => {
            const data = {
                dir: "files",
                authUser: { id: "user-id", iat: 1_800_000_000, exp: 1_900_000_000, roles: ["FTP"] as Role[] }
            };
            await ftpFacade.dir(data);
            directoryCache.delete("user-id", "files");
            await ftpFacade.dir(data);
            ftpService.dir.mockClear();
            await vi.advanceTimersByTimeAsync(5000);
            expect(ftpService.dir).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(5000);
            expect(ftpService.dir).toHaveBeenCalledTimes(2);
        });

        it("reuses an in-flight watcher without restoring an obsolete directory hash", async () => {
            const data = {
                dir: "files",
                authUser: { id: "user-id", iat: 1_800_000_000, exp: 1_900_000_000, roles: ["FTP"] as Role[] }
            };
            await ftpFacade.dir(data);
            let resolveWatcher: (entries: FtpEntry[]) => void = () => {};
            ftpService.dir.mockImplementationOnce(() => {
                return new Promise((resolve) => {
                    resolveWatcher = resolve;
                });
            });
            await vi.advanceTimersByTimeAsync(5000);
            directoryCache.delete("user-id", "files");
            await ftpFacade.dir(data);
            const current = directoryCache.get("user-id", "files");
            ftpService.dir.mockClear();
            resolveWatcher([{ name: "changed", type: "FILE" }]);
            await vi.advanceTimersByTimeAsync(0);
            expect(directoryCache.get("user-id", "files")).toBe(current);
            expect(socketSessionsFacade.notify).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(5000);
            expect(ftpService.dir).toHaveBeenCalledTimes(1);
        });

        it("stops polling after an SFTP disconnect and watches again when the directory is listed", async () => {
            const data = {
                dir: "files",
                authUser: { id: "user-id", iat: 1_800_000_000, exp: 1_900_000_000, roles: ["FTP"] as Role[] }
            };
            await ftpFacade.dir(data);
            ftpService.dir.mockClear();
            ftpService.dir.mockRejectedValueOnce(
                new ApiError({ message: "Servidor desconectado", apiError: "FTP_POOL_RESTORE_FAILED", status: 503 })
            );

            await vi.advanceTimersByTimeAsync(10000);
            expect(ftpService.dir).toHaveBeenCalledExactlyOnceWith({
                dir: "files",
                authUser: { id: "user-id" },
                watcher: true
            });
            expect(directoryCache.has("user-id", "files")).toBe(false);

            await ftpFacade.dir(data);
            ftpService.dir.mockClear();
            await vi.advanceTimersByTimeAsync(5000);
            expect(ftpService.dir).toHaveBeenCalledOnce();
        });

        it("stops watching a directory removed from the cache", async () => {
            const data = {
                dir: "files",
                authUser: { id: "user-id", iat: 1_800_000_000, exp: 1_900_000_000, roles: ["FTP"] as Role[] }
            };
            await ftpFacade.dir(data);
            directoryCache.delete("user-id", "files");
            ftpService.dir.mockClear();
            await vi.advanceTimersByTimeAsync(10000);
            expect(ftpService.dir).not.toHaveBeenCalled();
            await ftpFacade.dir(data);
            ftpService.dir.mockClear();
            await vi.advanceTimersByTimeAsync(5000);
            expect(ftpService.dir).toHaveBeenCalledTimes(1);
        });

        it("should delegate temporary media streams", async () => {
            const data = {
                id: "media-id",
                range: "bytes=0-99",
                method: "GET",
                stream: new PassThrough() as unknown as import("node:http").ServerResponse
            };
            await ftpFacade.streamMedia(data);
            expect(ftpService.streamMedia).toHaveBeenCalledWith(data);
        });

        it("should return thumbnail candidates before caching their generated buffers", async () => {
            const data = {
                dir: "files",
                authUser: { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] }
            };
            const entries = [
                { name: "folder", type: "d" },
                { name: "photo.jpg", type: "FILE", supportsThumbnail: true },
                { name: "notes.txt", type: "FILE", supportsThumbnail: false }
            ];
            let resolveThumbnails;
            ftpService.dir.mockResolvedValue(entries);
            ftpService.getThumbnails.mockImplementation(({ callback }) => {
                return new Promise<void>((resolve) => {
                    resolveThumbnails = async (thumbnail: Buffer | null) => {
                        await callback({ name: "photo.jpg", thumbnail });
                        resolve();
                    };
                });
            });
            await expect(ftpFacade.dir(data)).resolves.toEqual({
                hash: expect.any(String),
                data: [
                    { name: "folder", type: "DIR" },
                    { name: "photo.jpg", type: "FILE", supportsThumbnail: true },
                    { name: "notes.txt", type: "FILE", supportsThumbnail: false }
                ]
            });
            expect(memoryCache.get("user-id", "files")).toEqual(new Map());
            expect(ftpService.getThumbnails).toHaveBeenCalledWith({
                ...data,
                names: ["photo.jpg"],
                callback: expect.any(Function)
            });
            await expect(
                ftpFacade.getThumbnail({ dir: data.dir, name: "photo.jpg", authUser: data.authUser })
            ).rejects.toMatchObject({
                code: "FTP_THUMBNAIL_PENDING"
            });
            expect(ftpService.getThumbnails).toHaveBeenCalledOnce();
            await resolveThumbnails!(Buffer.from("thumbnail"));
            await Promise.resolve();
            await Promise.resolve();
            await expect(
                ftpFacade.getThumbnail({ dir: data.dir, name: "photo.jpg", authUser: data.authUser })
            ).resolves.toEqual(Buffer.from("thumbnail"));
        });

        it("should update the directory hash every five seconds without exposing its metadata", async () => {
            const data = {
                dir: "files",
                authUser: { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] }
            };
            ftpService.dir
                .mockResolvedValueOnce([
                    {
                        name: "photo.jpg",
                        type: "FILE",
                        size: 100,
                        modifyTime: "2026-09-20T10:00:00.000Z",
                        supportsThumbnail: true
                    }
                ])
                .mockResolvedValueOnce([
                    {
                        name: "photo.jpg",
                        type: "FILE",
                        size: 200,
                        modifyTime: "2026-09-20T10:01:00.000Z",
                        supportsThumbnail: true
                    }
                ]);
            await expect(ftpFacade.dir(data)).resolves.toEqual({
                hash: expect.any(String),
                data: [{ name: "photo.jpg", type: "FILE", supportsThumbnail: true }]
            });
            const initialHash = directoryCache.get("user-id", "files")!.hash;
            await vi.advanceTimersByTimeAsync(5000);
            expect(ftpService.dir).toHaveBeenCalledTimes(2);
            expect(directoryCache.get("user-id", "files")).toEqual({
                hash: expect.not.stringMatching(initialHash)
            });
            expect(socketSessionsFacade.notify).toHaveBeenCalledWith({
                entity: "ftp",
                data: { dir: "files", version: directoryCache.get("user-id", "files")!.hash },
                ownerId: "user-id"
            });
        });

        it("should synchronize cached thumbnails with external directory changes", async () => {
            const data = {
                dir: "files",
                authUser: { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] }
            };
            ftpService.dir.mockResolvedValueOnce([
                { name: "old.jpg", type: "FILE", supportsThumbnail: true },
                { name: "removed.jpg", type: "FILE", supportsThumbnail: true },
                { name: "notes.txt", type: "FILE", supportsThumbnail: false }
            ]);
            ftpService.getThumbnails.mockImplementation(async ({ names, callback }) => {
                for (const name of names) {
                    await callback({ name, thumbnail: Buffer.from(name) });
                }
            });
            await ftpFacade.dir(data);
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
            ftpService.dir.mockResolvedValueOnce([
                { name: "old.jpg", type: "FILE", supportsThumbnail: true },
                { name: "new.jpg", type: "FILE", supportsThumbnail: true },
                { name: "notes.txt", type: "FILE", supportsThumbnail: false }
            ]);
            await expect(ftpFacade.dir(data)).resolves.toEqual({
                hash: expect.any(String),
                data: [
                    { name: "old.jpg", type: "FILE", supportsThumbnail: true },
                    { name: "new.jpg", type: "FILE", supportsThumbnail: true },
                    { name: "notes.txt", type: "FILE", supportsThumbnail: false }
                ]
            });
            await Promise.resolve();
            await Promise.resolve();
            expect(ftpService.getThumbnails).toHaveBeenLastCalledWith({
                ...data,
                names: ["new.jpg"],
                callback: expect.any(Function)
            });
            expect(memoryCache.get("user-id", "files")!.has("removed.jpg")).toBe(false);
            expect(memoryCache.get("user-id", "files")!.has("notes.txt")).toBe(false);
        });

        it("ignores an old thumbnail result when the same file is listed again in a new job", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const dir = "files";
            const photo = { name: "photo.jpg", type: "FILE", supportsThumbnail: true };
            const other = { name: "other.jpg", type: "FILE", supportsThumbnail: true };
            ftpService.dir
                .mockResolvedValueOnce([photo, other])
                .mockResolvedValueOnce([other])
                .mockResolvedValueOnce([photo, other]);
            const first = Promise.withResolvers<FtpThumbnailsParams<Buffer>["callback"]>();
            const second = Promise.withResolvers<FtpThumbnailsParams<Buffer>["callback"]>();
            ftpService.getThumbnails
                .mockImplementationOnce(async ({ callback }) => {
                    first.resolve(callback);
                })
                .mockImplementationOnce(async ({ callback }) => {
                    second.resolve(callback);
                });

            await ftpFacade.dir({ dir, authUser });
            await ftpFacade.dir({ dir, authUser });
            await ftpFacade.dir({ dir, authUser });
            const originalCallback = await first.promise;
            await originalCallback({ name: photo.name, thumbnail: Buffer.from("obsolete") });
            await expect(ftpFacade.getThumbnail({ dir, authUser, name: photo.name })).rejects.toMatchObject({
                code: "FTP_THUMBNAIL_PENDING"
            });

            const currentCallback = await second.promise;
            const thumbnail = Buffer.from("current");
            await currentCallback({ name: photo.name, thumbnail });
            await expect(ftpFacade.getThumbnail({ dir, authUser, name: photo.name })).resolves.toEqual(thumbnail);
        });

        it("should reuse the same thumbnail cache and regenerate it after deletion", async () => {
            const data = {
                dir: "files",
                authUser: { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] }
            };
            ftpService.dir.mockResolvedValue([{ name: "photo.jpg", type: "FILE", supportsThumbnail: true }]);
            ftpService.getThumbnails.mockImplementation(async ({ names, callback }) => {
                for (const name of names) {
                    await callback({ name, thumbnail: Buffer.from("thumbnail") });
                }
            });
            await ftpFacade.dir(data);
            await Promise.resolve();
            await vi.advanceTimersByTimeAsync(10 * 60 * 1000 - 1);
            await ftpFacade.dir(data);
            expect(ftpService.getThumbnails).toHaveBeenCalledOnce();
            await expect(
                ftpFacade.getThumbnail({ dir: data.dir, name: "photo.jpg", authUser: data.authUser })
            ).resolves.toEqual(Buffer.from("thumbnail"));
            memoryCache.delete("user-id", "files");
            ftpService.dir.mockClear();
            let resolveThumbnails;
            ftpService.getThumbnails.mockImplementationOnce(({ callback }) => {
                return new Promise<void>((resolve) => {
                    resolveThumbnails = async (thumbnail: Buffer | null) => {
                        await callback({ name: "photo.jpg", thumbnail });
                        resolve();
                    };
                });
            });
            await expect(
                ftpFacade.getThumbnail({ dir: data.dir, name: "photo.jpg", authUser: data.authUser })
            ).rejects.toMatchObject({
                code: "FTP_THUMBNAIL_PENDING"
            });
            expect(ftpService.dir).toHaveBeenCalledWith({
                dir: data.dir,
                authUser: data.authUser,
                pool: "thumbnail"
            });
            await resolveThumbnails!(Buffer.from("thumbnail"));
            await Promise.resolve();
            await Promise.resolve();
            await expect(
                ftpFacade.getThumbnail({ dir: data.dir, name: "photo.jpg", authUser: data.authUser })
            ).resolves.toEqual(Buffer.from("thumbnail"));
            expect(ftpService.getThumbnails).toHaveBeenCalledTimes(2);
        });

        it("should return thumbnails from the requested cached directory", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            ftpService.getThumbnails.mockImplementation(async ({ names, callback }) => {
                for (const name of names) {
                    await callback({ name, thumbnail: Buffer.from(name.split(".")[0]) });
                }
            });
            ftpService.dir.mockResolvedValueOnce([{ name: "first.jpg", type: "FILE", supportsThumbnail: true }]);
            await ftpFacade.dir({ dir: "first", authUser });
            await Promise.resolve();
            ftpService.dir.mockResolvedValueOnce([{ name: "second.jpg", type: "FILE", supportsThumbnail: true }]);
            await ftpFacade.dir({ dir: "second", authUser });
            await Promise.resolve();
            await expect(ftpFacade.getThumbnail({ dir: "first", name: "first.jpg", authUser })).resolves.toEqual(
                Buffer.from("first")
            );
            await expect(ftpFacade.getThumbnail({ dir: "second", name: "second.jpg", authUser })).resolves.toEqual(
                Buffer.from("second")
            );
        });

        it("should return null when the file has no generated thumbnail", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            ftpService.dir.mockResolvedValue([{ name: "photo.jpg", type: "FILE", supportsThumbnail: true }]);
            ftpService.getThumbnails.mockImplementation(async ({ names, callback }) => {
                for (const name of names) {
                    await callback({ name, thumbnail: null });
                }
            });
            await ftpFacade.dir({ dir: "files", authUser });
            await Promise.resolve();
            expect(memoryCache.get("user-id", "files")!.get("photo.jpg")).toBeNull();
            await expect(ftpFacade.getThumbnail({ dir: "files", name: "photo.jpg", authUser })).resolves.toBeNull();
        });

        it("should create download sessions", async () => {
            const data = {
                dir: "files",
                entries: [],
                authUser: { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] }
            };
            ftpService.createDownload.mockResolvedValue({ id: "download-id", entries: [] });
            await expect(ftpFacade.createDownload(data)).resolves.toEqual({ id: "download-id", entries: [] });
            expect(ftpService.createDownload).toHaveBeenCalledWith(data);
        });

        it("should download individual session files", async () => {
            const data = {
                id: "download-id",
                entryPath: "docs/file.txt",
                authUser: { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] },
                stream: new PassThrough()
            };
            await ftpFacade.downloadEntry(data);
            expect(ftpService.download).toHaveBeenCalledWith(data);
        });
    });

    describe("write operations", () => {
        it("persists delete items before removing them and completes when the deletion finishes", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "a.txt", type: "FILE" }];
            ftpService.delete.mockImplementation(async ({ onStart, onEntry, onApplied, onComplete }) => {
                await onStart(entries[0]);
                await onEntry(entries[0]);
                await onApplied(entries[0]);
                await onComplete({ list: async () => [] });
            });
            await ftpFacade.delete({ dir: "files", entries, authUser });
            expect(ftpOperationsFacade.create).toHaveBeenCalledWith({
                clientTx: {},
                operation: { user_id: "user-id", type: "DELETE" },
                items: [{ source_path: "files/a.txt", destination_path: null }]
            });
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenNthCalledWith(1, {
                id: "item-0",
                status: "APPLYING"
            });
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenNthCalledWith(2, {
                id: "item-0",
                status: "APPLIED"
            });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledWith({ id: "operation-id", status: "COMPLETED" });
        });

        it("keeps a completed deletion when the updated directory cannot be listed", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "a.txt", type: "FILE" }];
            const error = new Error("directory unavailable");
            ftpService.delete.mockImplementation(async ({ onStart, onComplete }) => {
                await onStart(entries[0]);
                await onComplete({ list: vi.fn().mockRejectedValue(error) });
            });
            await expect(ftpFacade.delete({ dir: "files", entries, authUser })).rejects.toBe(error);
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledExactlyOnceWith({
                id: "operation-id",
                status: "COMPLETED"
            });
        });

        it("leaves an interrupted delete pending and reports the connection failure", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "a.txt", type: "FILE" }];
            ftpService.delete.mockImplementation(async ({ onStart, onConnectionFailure }) => {
                await onStart(entries[0]);
                onConnectionFailure();
                throw new Error("connection closed");
            });
            await expect(ftpFacade.delete({ dir: "files", entries, authUser })).rejects.toMatchObject({
                code: "FTP_DELETE_INTERRUPTED",
                message: "Servidor desconectado",
                details: [{ message: "La operación se reanudará al reconectar." }]
            });
            expect(ftpOperationsFacade.updateStatus).not.toHaveBeenCalled();
            expect(ftpOperationsFacade.create).toHaveBeenCalledOnce();
        });
        it.each([
            ["makeDir", { name: "docs", type: "DIR" }, { dir: "files", name: "docs" }],
            [
                "rename",
                { name: "renamed.txt", type: "FILE" },
                {
                    dir: "files",
                    entry: { name: "file.txt", type: "FILE" },
                    newName: "renamed.txt"
                }
            ]
        ] as const)("should execute %s and return its synchronized directory", async (method, result, methodData) => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const data = { ...methodData, authUser };
            ftpService[method].mockResolvedValue(result);
            const operation =
                "name" in methodData
                    ? ftpFacade.makeDir({ ...methodData, authUser })
                    : ftpFacade.rename({ ...methodData, authUser });
            await expect(operation).resolves.toEqual({ hash: expect.any(String), data: [] });
            expect(ftpService[method]).toHaveBeenCalledWith({ ...data, onApplying: expect.any(Function) });
            expect(ftpService.dir).toHaveBeenCalledWith({ dir: "files", authUser });
            expect(socketSessionsFacade.notify).toHaveBeenCalledWith({
                entity: "ftp",
                data: { dir: "files", version: expect.any(String) },
                ownerId: authUser.id
            });
        });

        it("should notify the root directory with its app relative path", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            ftpService.makeDir.mockResolvedValue({ name: "docs", type: "DIR" });
            await ftpFacade.makeDir({ dir: ".", name: "docs", authUser });
            expect(socketSessionsFacade.notify).toHaveBeenCalledWith({
                entity: "ftp",
                data: { dir: " ", version: expect.any(String) },
                ownerId: authUser.id
            });
        });

        it("reads the current directory from the transfer pool when an upload completes", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            ftpService.completeUpload.mockImplementation(({ onComplete }) => onComplete({ dir: "files" }));
            ftpService.dir.mockResolvedValue([{ name: "new-folder", type: "d", modifyTime: 0, size: 0 }]);
            await expect(ftpFacade.completeUpload({ id: "upload-id", authUser })).resolves.toEqual({
                hash: expect.any(String),
                data: [expect.objectContaining({ name: "new-folder" })]
            });
            expect(ftpService.dir).toHaveBeenCalledExactlyOnceWith({ dir: "files", authUser, pool: "transfer" });
            expect(socketSessionsFacade.notify).toHaveBeenCalledWith({
                entity: "ftp",
                data: { dir: "files", version: expect.any(String) },
                ownerId: authUser.id
            });
        });

        it("persists upload roots and updates their state through service callbacks", async () => {
            const authUser = { iat: 1, exp: 2, id: "user-id", roles: ["FTP"] as Role[] };
            const entries = [
                { path: "photos/a.jpg", type: "FILE" as const },
                { path: "photos/b.jpg", type: "FILE" as const }
            ];
            ftpOperationsFacade.create.mockResolvedValue({
                id: "operation-id",
                parent_id: null,
                items: [{ id: "item-id", source_path: null, destination_path: "files/photos" }]
            });
            ftpService.createUpload.mockImplementation(async ({ onPrepared }) => {
                const lifecycle = await onPrepared({ id: "upload-id", entries });
                expect(lifecycle.operationId).toBe("operation-id");
                await lifecycle.start({ root: "photos", destination: "files/photos" });
                await lifecycle.applied({ root: "photos" });
                return { id: "upload-id", entries };
            });
            await ftpFacade.createUpload({ dir: "files", entries, authUser });
            expect(ftpOperationsFacade.create).toHaveBeenCalledWith({
                clientTx: {},
                operation: { user_id: "user-id", type: "UPLOAD" },
                items: [{ source_path: null, destination_path: "files/photos" }]
            });
            expect(ftpOperationsFacade.updateItemDestination).toHaveBeenCalledExactlyOnceWith({
                id: "item-id",
                destination_path: "files/photos",
                status: "APPLYING"
            });
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenCalledExactlyOnceWith({
                id: "item-id",
                status: "APPLIED"
            });
            ftpService.completeUpload.mockImplementation(({ onComplete }) => onComplete({ dir: "files" }));
            await ftpFacade.completeUpload({ id: "upload-id", authUser });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledWith({ id: "operation-id", status: "COMPLETED" });
        });

        it.each([
            new Error("upload failed"),
            new ApiError({
                message: "Se ha superado la cuota de almacenamiento",
                apiError: "FTP_QUOTA_EXCEEDED",
                status: 507
            }),
            new ApiError({
                message: "No hay espacio de almacenamiento suficiente",
                apiError: "FTP_STORAGE_FULL",
                status: 507
            })
        ])("rolls back the upload and preserves the original error (%s)", async (failure) => {
            const authUser = { iat: 1, exp: 2, id: "user-id", roles: ["FTP"] as Role[] };
            const entries = [{ path: "a.txt", type: "FILE" as const }];
            ftpOperationsFacade.create.mockResolvedValue({
                id: "operation-id",
                parent_id: null,
                items: [{ id: "item-id", source_path: null, destination_path: "files/a.txt" }]
            });
            ftpService.createUpload.mockImplementation(async ({ onPrepared }) => {
                await onPrepared({ id: "upload-id", entries });
                return { id: "upload-id", entries };
            });
            ftpService.upload.mockRejectedValue(failure);
            ftpService.rollbackUpload.mockResolvedValue({
                failed: false,
                connectionLost: false,
                durationMs: 120,
                sizeBytes: 4
            });
            await ftpFacade.createUpload({ dir: "files", entries, authUser });
            await expect(ftpFacade.uploadEntry({ id: "upload-id", entryPath: "a.txt", authUser })).rejects.toBe(
                failure
            );
            expect(ftpOperationsFacade.updateStatus).toHaveBeenNthCalledWith(1, {
                id: "operation-id",
                status: "ROLLING_BACK"
            });
            expect(ftpService.rollbackUpload).toHaveBeenCalledWith({ id: "upload-id", authUser });
            expect(ftpOperationsFacade.updateStatus.mock.invocationCallOrder[0]).toBeLessThan(
                ftpService.rollbackUpload.mock.invocationCallOrder[0]
            );
            expect(ftpOperationsFacade.updateStatus).toHaveBeenNthCalledWith(2, {
                id: "operation-id",
                status: "FAILED"
            });
        });

        it("does not roll back an upload while its completion is being recorded", async () => {
            const authUser = { iat: 1, exp: 2, id: "user-id", roles: ["FTP"] as Role[] };
            const entries = [{ path: "a.txt", type: "FILE" as const }];
            const recording = Promise.withResolvers<void>();
            ftpService.createUpload.mockImplementation(async ({ onPrepared }) => {
                await onPrepared({ id: "upload-id", entries });
                return { id: "upload-id", entries };
            });
            ftpService.completeUpload.mockImplementation(({ onComplete }) => onComplete({ dir: "files" }));
            ftpOperationsFacade.updateStatus.mockReturnValue(recording.promise);
            await ftpFacade.createUpload({ dir: "files", entries, authUser });
            const completion = ftpFacade.completeUpload({ id: "upload-id", authUser });
            await vi.waitFor(() => expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledOnce());

            await expect(ftpFacade.cancelTransfer({ id: "upload-id", authUser })).rejects.toMatchObject({
                status: 409
            });
            recording.resolve();
            await completion;
            expect(ftpService.rollbackUpload).not.toHaveBeenCalled();
        });

        it("keeps the upload in rollback when cleanup loses the connection", async () => {
            const authUser = { iat: 1, exp: 2, id: "user-id", roles: ["FTP"] as Role[] };
            const entries = [{ path: "a.txt", type: "FILE" as const }];
            ftpOperationsFacade.create.mockResolvedValue({
                id: "operation-id",
                parent_id: null,
                items: [{ id: "item-id", source_path: null, destination_path: "files/a.txt" }]
            });
            ftpService.createUpload.mockImplementation(async ({ onPrepared }) => {
                await onPrepared({ id: "upload-id", entries });
                return { id: "upload-id", entries };
            });
            ftpService.upload.mockRejectedValue(new Error("connection closed"));
            ftpService.rollbackUpload.mockResolvedValue({
                failed: false,
                connectionLost: true,
                durationMs: 120,
                sizeBytes: 4
            });
            await ftpFacade.createUpload({ dir: "files", entries, authUser });
            await expect(ftpFacade.uploadEntry({ id: "upload-id", entryPath: "a.txt", authUser })).rejects.toThrow(
                "connection closed"
            );
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledOnce();
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledWith({
                id: "operation-id",
                status: "ROLLING_BACK"
            });
        });

        it("resumes cleanup when the pools reopen during the live rollback", async () => {
            const authUser = { iat: 1, exp: 2, id: "user-id", roles: ["FTP"] as Role[] };
            const entries = [{ path: "a.txt", type: "FILE" as const }];
            const operation = {
                id: "operation-id",
                type: "UPLOAD",
                parent_id: null,
                status: "ROLLING_BACK",
                items: [{ id: "item-0", destination_path: "files/a.txt", status: "APPLYING" }]
            };
            const cleanup = Promise.withResolvers<FtpUploadRollbackResult>();
            ftpOperationsFacade.getAll.mockResolvedValue([operation]);
            ftpOperationsFacade.getById.mockResolvedValue(operation);
            ftpService.createUpload.mockImplementation(async ({ onPrepared }) => {
                await onPrepared({ id: "upload-id", entries });
                return { id: "upload-id", entries };
            });
            ftpService.rollbackUpload.mockReturnValue(cleanup.promise);
            await ftpFacade.createUpload({ dir: "files", entries, authUser });
            const cancellation = ftpFacade.cancelTransfer({ id: "upload-id", authUser });
            await vi.waitFor(() => expect(ftpService.rollbackUpload).toHaveBeenCalledOnce());

            const recovery = ftpFacade.recoverOperations({ ownerId: authUser.id });
            await vi.waitFor(() => expect(ftpOperationsFacade.getAll).toHaveBeenCalledOnce());
            expect(ftpService.delete).not.toHaveBeenCalled();
            cleanup.resolve({ failed: false, connectionLost: true, durationMs: 120, sizeBytes: 4 });
            await Promise.all([cancellation, recovery]);
            expect(ftpService.delete).toHaveBeenCalledOnce();
        });

        it("coordinates an expired upload as a cancellation", async () => {
            using log = vi.spyOn(Logger.prototype, "info").mockImplementation(() => {});
            const authUser = { iat: 1, exp: 2, id: "user-id", roles: ["FTP"] as Role[] };
            const entries = [{ path: "a.txt", type: "FILE" as const }];
            let expire: (() => Promise<void>) | undefined;
            ftpOperationsFacade.create.mockResolvedValue({
                id: "operation-id",
                parent_id: null,
                items: [{ id: "item-id", source_path: null, destination_path: "files/a.txt" }]
            });
            ftpService.createUpload.mockImplementation(async ({ onPrepared, onExpired }) => {
                await onPrepared({ id: "upload-id", entries });
                expire = () => onExpired({ id: "upload-id" });
                return { id: "upload-id", entries };
            });
            ftpService.rollbackUpload.mockResolvedValue({
                failed: false,
                connectionLost: false,
                durationMs: 120,
                sizeBytes: 4
            });
            await ftpFacade.createUpload({ dir: "files", entries, authUser });
            await expire?.();
            expect(ftpOperationsFacade.updateStatus).toHaveBeenNthCalledWith(1, {
                id: "operation-id",
                status: "ROLLING_BACK"
            });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenNthCalledWith(2, {
                id: "operation-id",
                status: "CANCELLED"
            });
            expect(log).toHaveBeenCalledWith(
                expect.objectContaining({
                    event: "sftp.operation.cancelled",
                    message: "SFTP upload expired",
                    context:
                        "User: user-id\nuploadId: upload-id\noperationId: operation-id\nOperation: upload\nReceived size: 4 bytes\nDuration: 120 ms"
                })
            );
        });

        it("returns the destination listing after copying", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            ftpService.copy.mockImplementation(async ({ onPrepared, onStart, onApplied, onComplete }) => {
                const destinationPath = "target/file (1).txt";
                await onPrepared({ plans: [{ sourcePath: "source/file.txt", destinationPath }] });
                await onStart({ index: 0, destinationPath });
                await onApplied({ index: 0 });
                await onComplete({});
                expect(ftpService.dir).toHaveBeenCalledOnce();
                expect(socketSessionsFacade.notify).not.toHaveBeenCalled();
            });
            await expect(ftpFacade.copy({ dir: "source", destination: "target", entries, authUser })).resolves.toEqual({
                hash: expect.any(String),
                data: []
            });
            expect(socketSessionsFacade.notify).toHaveBeenCalledWith({
                entity: "ftp",
                data: { dir: "target", version: expect.any(String) },
                ownerId: authUser.id
            });
            expect(ftpOperationsFacade.create).toHaveBeenCalledWith({
                clientTx: {},
                operation: { user_id: authUser.id, type: "COPY" },
                items: [{ source_path: "source/file.txt", destination_path: "target/file (1).txt" }]
            });
            expect(ftpOperationsFacade.updateItemDestination).toHaveBeenCalledExactlyOnceWith({
                id: "item-0",
                destination_path: "target/file (1).txt",
                status: "APPLYING"
            });
            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenCalledExactlyOnceWith({
                id: "item-0",
                status: "APPLIED"
            });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledExactlyOnceWith({
                id: "operation-id",
                status: "COMPLETED"
            });
        });

        it("retries only null thumbnails under the actual COPY destination after a collision", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const planned = "target/photos";
            const copied = "target/photos (1)";
            const directory = `${copied}/nested`;
            const valid = Buffer.from("cached");
            const generated = Buffer.from("generated");
            memoryCache.set(
                authUser.id,
                directory,
                new Map([
                    ["partial.jpg", null],
                    ["valid.jpg", valid]
                ])
            );
            memoryCache.set(authUser.id, planned, new Map([["untouched.jpg", null]]));
            ftpService.copy.mockImplementation(async ({ onPrepared, onStart, onApplied, onComplete }) => {
                await onPrepared({ plans: [{ sourcePath: "source/photos", destinationPath: planned }] });
                await onStart({ index: 0, destinationPath: copied });
                await onApplied({ index: 0 });
                expect(ftpService.getThumbnails).not.toHaveBeenCalled();
                await onComplete({});
            });
            ftpService.getThumbnails.mockImplementation(async ({ callback }) => {
                expect(FTP_QUEUE_CONTEXT.getStore()).toBeUndefined();
                await callback({ name: "partial.jpg", thumbnail: generated });
            });

            await ftpFacade.copy({
                dir: "source",
                destination: "target",
                authUser,
                entries: [{ name: "photos", type: "DIR" }]
            });

            expect(ftpService.getThumbnails).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({ dir: directory, names: ["partial.jpg"] })
            );
            expect(memoryCache.get(authUser.id, directory)).toEqual(
                new Map([
                    ["partial.jpg", generated],
                    ["valid.jpg", valid]
                ])
            );
            expect(memoryCache.get(authUser.id, planned)?.get("untouched.jpg")).toBeNull();
        });

        it.each([null, Buffer.from("ready"), new Error("thumbnail batch stopped")])(
            "handles an in-flight thumbnail result of %s after MOVE",
            async (thumbnail) => {
                const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
                const directory = "target/photos";
                const firstResult = Promise.withResolvers<Buffer | null>();
                ftpService.dir.mockImplementation(async ({ dir }) => {
                    return dir === directory ? [{ name: "view.jpg", type: "-", size: 1, modifyTime: 1 }] : [];
                });
                ftpService.getThumbnails.mockImplementationOnce(async ({ callback }) => {
                    await callback({ name: "view.jpg", thumbnail: await firstResult.promise });
                });
                ftpService.move.mockImplementation(async ({ onPrepared, onStart, onApplied, onComplete }) => {
                    await onPrepared({ plans: [{ sourcePath: "source/photos", destinationPath: directory }] });
                    await onStart({ index: 0, destinationPath: directory });
                    await onApplied({ index: 0 });
                    await onComplete({});
                });

                await ftpFacade.dir({ dir: directory, authUser });
                await ftpFacade.move({
                    dir: "source",
                    destination: "target",
                    authUser,
                    entries: [{ name: "photos", type: "DIR" }]
                });
                expect(ftpService.getThumbnails).toHaveBeenCalledTimes(1);

                if (thumbnail instanceof Error) {
                    firstResult.reject(thumbnail);
                } else {
                    firstResult.resolve(thumbnail);
                }

                await Promise.allSettled([firstResult.promise]);
                await vi.waitFor(() => {
                    expect(ftpService.getThumbnails).toHaveBeenCalledTimes(Buffer.isBuffer(thumbnail) ? 1 : 2);
                });
                if (Buffer.isBuffer(thumbnail)) {
                    expect(memoryCache.get(authUser.id, directory)?.get("view.jpg")).toBe(thumbnail);
                }
            }
        );

        it.each([
            { connectionLost: true, code: "FTP_COPY_INTERRUPTED", error: new Error("copy failed") },
            { connectionLost: false, code: "FTP_COPY_FAILED", error: new Error("copy failed") },
            {
                connectionLost: false,
                code: "FTP_QUOTA_EXCEEDED",
                error: new ApiError({
                    message: "Se ha superado la cuota de almacenamiento",
                    apiError: "FTP_QUOTA_EXCEEDED",
                    status: 507
                })
            }
        ])("handles copy failure $code", async ({ connectionLost, code, error }) => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const cleanup = vi.fn().mockResolvedValue(true);
            ftpService.copy.mockImplementation(async ({ onPrepared, onStart, onFailure }) => {
                const destinationPath = "target/file.txt";
                await onPrepared({ plans: [{ sourcePath: "source/file.txt", destinationPath }] });
                await onStart({ index: 0, destinationPath });
                await onFailure({
                    error,
                    connectionLost,
                    cleanup,
                    forStartedItems: async (callback: Parameters<FtpCopyFailure["forStartedItems"]>[0]) => {
                        await callback({ index: 0 });
                    }
                });
            });
            await expect(
                ftpFacade.copy({
                    dir: "source",
                    destination: "target",
                    authUser,
                    entries: [{ name: "file.txt", type: "FILE" }]
                })
            ).rejects.toMatchObject({
                code,
                details: connectionLost ? [{ message: "La operación se reanudará al reconectar." }] : undefined
            });
            if (connectionLost) {
                expect(cleanup).not.toHaveBeenCalled();
                expect(ftpOperationsFacade.updateStatus).not.toHaveBeenCalled();
            } else {
                expect(cleanup).toHaveBeenCalledOnce();
                expect(ftpOperationsFacade.updateStatusInTransaction).toHaveBeenNthCalledWith(1, {
                    clientTx: {},
                    id: "operation-id",
                    status: "ROLLING_BACK"
                });
                expect(ftpOperationsFacade.updateStatusInTransaction).toHaveBeenNthCalledWith(2, {
                    clientTx: {},
                    id: "operation-id",
                    status: "FAILED"
                });
                expect(ftpOperationsFacade.updateItemStatus.mock.calls).toEqual([
                    [{ clientTx: {}, id: "item-0", status: "RESTORING" }],
                    [{ clientTx: {}, id: "item-0", status: "RESTORED" }]
                ]);
                for (const [index, [item]] of ftpOperationsFacade.updateItemStatus.mock.calls.entries()) {
                    expect(item.clientTx).toBe(
                        ftpOperationsFacade.updateStatusInTransaction.mock.calls[index][0].clientTx
                    );
                }
            }
        });

        it("does not publish the copy listing if the completion state cannot be saved", async () => {
            const authUser = { id: "user-id", iat: 1, exp: 2, roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            ftpService.copy.mockImplementation(async ({ onPrepared, onComplete }) => {
                await onPrepared({ plans: [{ sourcePath: "source/file.txt", destinationPath: "target/file.txt" }] });
                await onComplete({});
            });
            const failure = new Error("Could not save completion");
            ftpOperationsFacade.updateStatus.mockRejectedValueOnce(failure);

            await expect(ftpFacade.copy({ dir: "source", destination: "target", entries, authUser })).rejects.toBe(
                failure
            );
            expect(socketSessionsFacade.notify).not.toHaveBeenCalled();
        });

        it("invalidates the destination cache when copying fails", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            directoryCache.set(authUser.id, "target", { hash: "old-hash" });
            ftpService.copy.mockRejectedValue(new Error("FTP error"));
            await expect(ftpFacade.copy({ dir: "source", destination: "target", entries, authUser })).rejects.toThrow(
                "FTP error"
            );
            expect(directoryCache.has(authUser.id, "target")).toBe(false);
            expect(ftpService.dir).not.toHaveBeenCalled();
        });

        it("should return both directories and relocate folder caches", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const thumbnail = new Map([["photo.jpg", Buffer.from("thumbnail")]]);
            const directory = { hash: "hash" };
            memoryCache.set("user-id", "source/photos", thumbnail);
            directoryCache.set("user-id", "source/photos", directory);
            const entries: FtpEntry[] = [{ name: "photos", type: "DIR" }];
            ftpService.dir.mockImplementation(async ({ dir }) => {
                return dir === "source"
                    ? [{ name: "remaining", type: "d", size: 0, modifyTime: 0 }]
                    : [{ name: "moved-photos", type: "d", size: 0, modifyTime: 0 }];
            });
            ftpService.move.mockImplementation(async ({ onEntry, onComplete }) => {
                await onEntry(entries[0], "moved-photos");
                await onComplete({});
                expect(ftpService.dir).toHaveBeenCalledTimes(2);
            });
            await expect(
                ftpFacade.move({ dir: "source", destination: "destination", entries, authUser })
            ).resolves.toEqual({
                origin: { hash: expect.any(String), data: [{ name: "remaining", type: "DIR" }] },
                destination: { hash: expect.any(String), data: [{ name: "moved-photos", type: "DIR" }] }
            });
            expect(ftpService.dir).toHaveBeenCalledWith(expect.objectContaining({ dir: "source", authUser }));
            expect(ftpService.dir).toHaveBeenCalledWith(expect.objectContaining({ dir: "destination", authUser }));
            expect(socketSessionsFacade.notify).toHaveBeenCalledWith({
                entity: "ftp",
                data: { dir: "source", version: expect.any(String) },
                ownerId: authUser.id
            });
            expect(socketSessionsFacade.notify).toHaveBeenCalledWith({
                entity: "ftp",
                data: { dir: "destination", version: expect.any(String) },
                ownerId: authUser.id
            });
            expect(memoryCache.get("user-id", "source/photos")).toBeUndefined();
            expect(memoryCache.get("user-id", "destination/moved-photos")).toBe(thumbnail);
            expect(directoryCache.has("user-id", "source/photos")).toBe(false);
            expect(directoryCache.get("user-id", "destination/moved-photos")).toEqual(directory);
        });

        it("retains the completed rename checkpoint when SFTP closes during the final listing", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            ftpService.move.mockImplementation(async ({ onPrepared, onStart, onApplied, onComplete, onFailure }) => {
                const destinationPath = "target/file.txt";
                await onPrepared({ plans: [{ sourcePath: "source/file.txt", destinationPath }] });
                await onStart({ index: 0, destinationPath });
                await onApplied({ index: 0 });
                let connectionLost = false;
                try {
                    await onComplete({
                        onConnectionFailure: () => {
                            connectionLost = true;
                        }
                    });
                } catch (error) {
                    await onFailure({ connectionLost, reservationId: "operation-id" });
                    throw error;
                }
            });
            ftpService.dir.mockImplementation(async ({ onConnectionFailure }) => {
                onConnectionFailure();
                throw new Error("Connection closed");
            });

            await expect(
                ftpFacade.move({ dir: "source", destination: "target", authUser, entries })
            ).rejects.toMatchObject({
                code: "FTP_MOVE_INTERRUPTED",
                details: [{ message: "La operación se reanudará al reconectar." }]
            });

            expect(ftpOperationsFacade.updateItemStatus).toHaveBeenLastCalledWith({ id: "item-0", status: "APPLIED" });
            expect(ftpOperationsFacade.updateStatus).not.toHaveBeenCalled();
            expect(ftpService.restoreMove).not.toHaveBeenCalled();
        });

        it("coordinates a cross-volume move with one operation ID", async () => {
            using log = vi.spyOn(Logger.prototype, "info").mockImplementation(() => {});
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            ftpService.move.mockImplementation(async ({ onPrepared, onStart, onDeferred }) => {
                const id = await onPrepared({
                    plans: [{ sourcePath: "source/file.txt", destinationPath: "target/file.txt" }]
                });
                await onStart({ index: 0, destinationPath: "target/file.txt" });
                await onDeferred({ index: 0 });
                return { id, entries, deferred: [0] };
            });
            ftpService.copy.mockImplementation(async ({ onStart, onApplied }) => {
                await onStart({ index: 0, destinationPath: "target/file (1).txt" });
                await onApplied({ index: 0 });
            });
            const list = vi.fn().mockResolvedValue([]);
            ftpService.delete.mockImplementation(async ({ onEntry, onStart, onApplied, onComplete }) => {
                await onStart(entries[0]);
                await onEntry(entries[0]);
                await onApplied(entries[0]);
                await onComplete({ list });
                expect(socketSessionsFacade.notify).not.toHaveBeenCalled();
            });
            await expect(ftpFacade.move({ dir: "source", destination: "target", entries, authUser })).resolves.toEqual({
                origin: { hash: expect.any(String), data: [] },
                destination: { hash: expect.any(String), data: [] }
            });
            expect(log).toHaveBeenCalledExactlyOnceWith({
                event: "sftp.operation.completed",
                message: "SFTP operation completed",
                context: expect.stringMatching(/Operation: move\noperationId: operation-id\nDuration: .* ms/)
            });
            expect(ftpService.copy).toHaveBeenCalledWith(
                expect.objectContaining({ operationId: "operation-id", entries })
            );
            expect(ftpService.delete).toHaveBeenCalledWith(
                expect.objectContaining({ operationId: "operation-id", entries })
            );
            expect(list.mock.calls).toEqual([["source"], ["target"]]);
            expect(ftpService.dir).not.toHaveBeenCalled();
            const commits = ftpOperationsFacade.updateStatusInTransaction.mock.calls.map(([params]) => params);
            expect(commits.map(({ id, status }) => [id, status])).toEqual([
                ["delete-id", "COMPLETED"],
                ["compound-id", "COMPLETED"],
                ["operation-id", "COMPLETED"]
            ]);
            for (const { clientTx } of commits) {
                expect(clientTx).toBe(commits[0].clientTx);
            }

            expect(socketSessionsFacade.notify).toHaveBeenCalledTimes(2);
            expect(ftpService.finishMove).toHaveBeenCalledWith({ id: "operation-id", authUser, rollback: false });
            expect(ftpService.copy.mock.invocationCallOrder[0]).toBeLessThan(
                ftpService.delete.mock.invocationCallOrder[0]
            );
        });

        it.each(["COMPLETED", "PENDING"])(
            "starts the missing DELETE when all COPY items are applied and the child is %s",
            async (copyStatus) => {
                const authUser = { id: "user-id" };
                const item = {
                    id: "item-0",
                    source_path: "source/file.txt",
                    destination_path: "target/file.txt",
                    status: "APPLIED"
                };
                const move = { id: "compound-id", type: "MOVE", parent_id: null, status: "PENDING", items: [item] };
                ftpOperationsFacade.getAll
                    .mockResolvedValueOnce([move])
                    .mockResolvedValueOnce([{ id: "copy-id", type: "COPY", parent_id: move.id, status: copyStatus }]);
                ftpOperationsFacade.getById.mockResolvedValue(move);
                ftpService.delete.mockImplementation(async ({ entries, onStart, onApplied }) => {
                    await onStart(entries[0]);
                    await onApplied(entries[0]);
                });

                await ftpFacade.recoverOperations({ ownerId: authUser.id });

                expect(ftpService.copy).not.toHaveBeenCalled();
                expect(ftpService.restoreMove).not.toHaveBeenCalled();
                expect(ftpOperationsFacade.startMoveDelete).toHaveBeenCalledWith(
                    expect.objectContaining({
                        parentId: move.id,
                        copyId: "copy-id",
                        userId: authUser.id
                    })
                );
                expect(ftpService.delete).toHaveBeenCalledWith(
                    expect.objectContaining({
                        dir: "source",
                        entries: [{ name: "file.txt" }],
                        operationId: move.id
                    })
                );
                expect(ftpOperationsFacade.startMoveDelete.mock.invocationCallOrder[0]).toBeLessThan(
                    ftpService.delete.mock.invocationCallOrder[0]
                );
                expect(ftpOperationsFacade.updateStatusInTransaction).toHaveBeenLastCalledWith({
                    clientTx: {},
                    id: move.id,
                    status: "COMPLETED"
                });
            }
        );

        it("retains a move interrupted during DELETE and only recovers the remaining origins", async () => {
            const items = [
                {
                    id: "item-0",
                    source_path: "source/done.txt",
                    destination_path: "target/done.txt",
                    status: "APPLIED"
                },
                {
                    id: "item-1",
                    source_path: "source/remaining.txt",
                    destination_path: "target/remaining.txt",
                    status: "APPLYING"
                }
            ];
            const move = { id: "compound-id", type: "MOVE", parent_id: null, status: "PENDING", items };
            const copy = { id: "copy-id", type: "COPY", parent_id: move.id, status: "COMPLETED" };
            const deletion = { id: "delete-id", type: "DELETE", parent_id: move.id, status: "PENDING" };
            ftpOperationsFacade.getAll
                .mockResolvedValueOnce([move])
                .mockResolvedValueOnce([copy, deletion])
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([move])
                .mockResolvedValueOnce([copy, deletion]);
            ftpOperationsFacade.getById.mockResolvedValue(move);
            ftpService.delete.mockImplementationOnce(async ({ onConnectionFailure }) => {
                onConnectionFailure();
                throw new Error("Connection closed");
            });

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpOperationsFacade.updateStatus).not.toHaveBeenCalled();
            expect(ftpService.restoreMove).not.toHaveBeenCalled();

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpService.copy).not.toHaveBeenCalled();
            expect(ftpOperationsFacade.startMoveDelete).not.toHaveBeenCalled();
            expect(ftpService.delete).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    dir: "source",
                    entries: [{ name: "remaining.txt" }],
                    operationId: move.id
                })
            );
            expect(ftpOperationsFacade.updateStatusInTransaction).toHaveBeenLastCalledWith({
                clientTx: {},
                id: move.id,
                status: "COMPLETED"
            });
        });

        it("restores the atomic items when the child MOVE fails after a restart", async () => {
            const root = {
                id: "root",
                type: "MOVE",
                parent_id: null,
                status: "PENDING",
                items: [
                    {
                        id: "direct",
                        source_path: "source/direct.txt",
                        destination_path: "target/direct.txt",
                        status: "APPLIED"
                    }
                ]
            };
            const compound = {
                id: "compound",
                type: "MOVE",
                parent_id: root.id,
                status: "PENDING",
                items: [
                    {
                        id: "cross",
                        source_path: "source/cross.txt",
                        destination_path: "target/cross.txt",
                        status: "APPLYING"
                    }
                ]
            };
            ftpOperationsFacade.getAll
                .mockResolvedValueOnce([root, compound])
                .mockResolvedValueOnce([compound])
                .mockResolvedValueOnce([
                    { id: "copy", type: "COPY", status: "COMPLETED" },
                    { id: "delete", type: "DELETE", status: "PENDING" }
                ]);
            ftpOperationsFacade.getById.mockResolvedValue(root);
            ftpService.delete.mockRejectedValueOnce(new Error("Permission denied"));

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpService.restoreMove).toHaveBeenNthCalledWith(
                1,
                expect.objectContaining({
                    mode: "delete",
                    operationId: root.id,
                    paths: [expect.objectContaining({ sourcePath: "source/cross.txt" })]
                })
            );
            expect(ftpService.restoreMove).toHaveBeenNthCalledWith(
                2,
                expect.objectContaining({
                    mode: "rename",
                    operationId: root.id,
                    paths: [expect.objectContaining({ sourcePath: "source/direct.txt" })]
                })
            );
            expect(ftpOperationsFacade.updateStatus).toHaveBeenNthCalledWith(1, {
                id: root.id,
                status: "ROLLING_BACK"
            });
            expect(ftpOperationsFacade.updateStatus).toHaveBeenLastCalledWith({ id: root.id, status: "FAILED" });
            expect(ftpOperationsFacade.getById).toHaveBeenCalledExactlyOnceWith({ id: root.id });
        });

        it.each(["COPY", "MOVE"])(
            "retries cached destination thumbnails when %s finishes after reconnecting",
            async (type) => {
                const ownerId = "user-id";
                const directory = "target/photos";
                memoryCache.set(ownerId, directory, new Map([["preview.jpg", null]]));
                const operation = {
                    id: "operation-id",
                    type,
                    parent_id: null,
                    status: "PENDING",
                    items: [
                        { id: "item-0", source_path: "source/photos", destination_path: directory, status: "APPLIED" }
                    ]
                };
                ftpOperationsFacade.getAll.mockResolvedValueOnce([operation]).mockResolvedValueOnce([]);
                ftpOperationsFacade.getById.mockResolvedValue(operation);

                await ftpFacade.recoverOperations({ ownerId });

                expect(ftpService.move).not.toHaveBeenCalled();
                expect(ftpService.copy).not.toHaveBeenCalled();
                expect(ftpService.getThumbnails).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ dir: directory, names: ["preview.jpg"], authUser: { id: ownerId } })
                );
                expect(ftpOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
                    id: operation.id,
                    status: "COMPLETED"
                });
            }
        );

        it("leaves move rollback recoverable when SFTP disconnects before the restore callback runs", async () => {
            const operation = {
                id: "move-id",
                type: "MOVE",
                parent_id: null,
                status: "ROLLING_BACK",
                items: [
                    {
                        id: "item-id",
                        source_path: "source/a.txt",
                        destination_path: "target/a.txt",
                        status: "APPLIED"
                    }
                ]
            };
            ftpOperationsFacade.getAll.mockResolvedValueOnce([operation]);
            ftpOperationsFacade.getById.mockResolvedValue(operation);
            ftpService.restoreMove.mockRejectedValueOnce(
                new ApiError({ message: "Servidor desconectado", apiError: "FTP_POOL_RESTORE_FAILED", status: 503 })
            );

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpService.restoreMove).toHaveBeenCalledOnce();
            expect(ftpOperationsFacade.updateStatus).toHaveBeenCalledExactlyOnceWith({
                id: operation.id,
                status: "ROLLING_BACK"
            });
        });

        it("resumes only the parent's rollback when the child rollback already ended", async () => {
            const root = {
                id: "root",
                type: "MOVE",
                parent_id: null,
                status: "ROLLING_BACK",
                items: [
                    {
                        id: "direct",
                        source_path: "source/direct.txt",
                        destination_path: "target/direct.txt",
                        status: "APPLIED"
                    }
                ]
            };
            const child = { id: "compound", type: "MOVE", parent_id: root.id, status: "FAILED", items: [] };
            ftpOperationsFacade.getAll.mockResolvedValueOnce([root]).mockResolvedValueOnce([child]);
            ftpOperationsFacade.getById.mockResolvedValue(root);

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpService.restoreMove).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    mode: "rename",
                    paths: [expect.objectContaining({ sourcePath: "source/direct.txt" })]
                })
            );
            expect(ftpService.delete).not.toHaveBeenCalled();
            expect(ftpOperationsFacade.updateStatus).toHaveBeenLastCalledWith({ id: root.id, status: "FAILED" });
        });

        it("resumes the rollback of a compound MOVE before considering DELETE", async () => {
            const item = {
                id: "item-0",
                source_path: "source/file.txt",
                destination_path: "target/file.txt",
                status: "APPLIED"
            };
            const move = { id: "compound-id", type: "MOVE", parent_id: null, status: "ROLLING_BACK", items: [item] };
            ftpOperationsFacade.getAll
                .mockResolvedValueOnce([move])
                .mockResolvedValueOnce([{ id: "copy-id", type: "COPY", parent_id: move.id, status: "PENDING" }]);
            ftpOperationsFacade.getById.mockResolvedValue(move);

            await ftpFacade.recoverOperations({ ownerId: "user-id" });

            expect(ftpService.restoreMove).not.toHaveBeenCalled();
            expect(ftpService.copy).not.toHaveBeenCalled();
            expect(ftpService.delete).toHaveBeenCalledWith(
                expect.objectContaining({
                    dir: "target",
                    entries: [{ name: "file.txt" }],
                    recovery: true
                })
            );
            expect(ftpOperationsFacade.startMoveDelete).not.toHaveBeenCalled();
            expect(ftpOperationsFacade.updateStatusInTransaction).toHaveBeenLastCalledWith({
                clientTx: {},
                id: move.id,
                status: "FAILED"
            });
        });

        it("rolls back the move when source deletion fails", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            ftpService.move.mockImplementation(async ({ onPrepared, onStart, onDeferred }) => {
                const id = await onPrepared({
                    plans: [{ sourcePath: "source/file.txt", destinationPath: "target/file.txt" }]
                });
                await onStart({ index: 0, destinationPath: "target/file.txt" });
                await onDeferred({ index: 0 });
                return { id, entries, deferred: [0] };
            });
            ftpService.copy.mockImplementation(async ({ onStart, onApplied }) => {
                await onStart({ index: 0, destinationPath: "target/file.txt" });
                await onApplied({ index: 0 });
            });
            ftpService.delete.mockRejectedValue(new Error("delete failed"));
            await expect(
                ftpFacade.move({ dir: "source", destination: "target", entries, authUser })
            ).rejects.toMatchObject({
                code: "FTP_MOVE_FAILED",
                message: "Error al mover los archivos"
            });
            expect(ftpService.restoreMove).toHaveBeenCalledWith(
                expect.objectContaining({
                    authUser,
                    mode: "delete",
                    operationId: "operation-id",
                    paths: [
                        expect.objectContaining({ sourcePath: "source/file.txt", destinationPath: "target/file.txt" })
                    ]
                })
            );
        });

        it("does not delete the source if the compound copy fails", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            ftpService.move.mockImplementation(async ({ onPrepared, onStart, onDeferred }) => {
                const id = await onPrepared({
                    plans: [{ sourcePath: "source/file.txt", destinationPath: "target/file.txt" }]
                });
                await onStart({ index: 0, destinationPath: "target/file.txt" });
                await onDeferred({ index: 0 });
                return { id, entries, deferred: [0] };
            });
            ftpService.copy.mockRejectedValue(new Error("copy failed"));
            await expect(
                ftpFacade.move({ dir: "source", destination: "target", entries, authUser })
            ).rejects.toMatchObject({
                code: "FTP_MOVE_FAILED"
            });
            expect(ftpService.delete).not.toHaveBeenCalled();
            expect(ftpService.finishMove).toHaveBeenCalledWith({ id: "operation-id", authUser, rollback: false });
            expect(ftpOperationsFacade.startMoveDelete).not.toHaveBeenCalled();
        });

        it("restores copied entries if the final refresh fails after deletion", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            ftpService.move.mockImplementation(async ({ onPrepared, onStart, onDeferred }) => {
                const id = await onPrepared({
                    plans: [{ sourcePath: "source/file.txt", destinationPath: "target/file.txt" }]
                });
                await onStart({ index: 0, destinationPath: "target/file.txt" });
                await onDeferred({ index: 0 });
                return { id, entries, deferred: [0] };
            });
            ftpService.copy.mockImplementation(async ({ onStart, onApplied }) => {
                await onStart({ index: 0, destinationPath: "target/file (1).txt" });
                await onApplied({ index: 0 });
            });
            ftpService.delete.mockImplementation(async ({ onEntry, onStart, onApplied, onComplete }) => {
                await onStart(entries[0]);
                await onEntry(entries[0]);
                await onApplied(entries[0]);
                await onComplete({ list: vi.fn().mockRejectedValue(new Error("listing failed")) });
            });
            await expect(
                ftpFacade.move({ dir: "source", destination: "target", entries, authUser })
            ).rejects.toMatchObject({
                code: "FTP_MOVE_FAILED"
            });
            expect(ftpService.restoreMove).toHaveBeenCalledWith(
                expect.objectContaining({
                    authUser,
                    mode: "delete",
                    operationId: "operation-id",
                    paths: [
                        expect.objectContaining({
                            sourcePath: "source/file.txt",
                            destinationPath: "target/file (1).txt"
                        })
                    ]
                })
            );
        });

        it("should delete renamed folder caches", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const directory = { hash: "hash" };
            const bufferMap = new Map();
            memoryCache.set("user-id", "files/photos", bufferMap);
            directoryCache.set("user-id", "files/photos", directory);
            ftpService.rename.mockResolvedValue({ name: "renamed", type: "DIR" });
            ftpService.dir.mockResolvedValue([{ name: "renamed", type: "DIR" }]);
            await ftpFacade.rename({
                dir: "files",
                entry: { name: "photos", type: "DIR" },
                newName: "renamed",
                authUser
            });
            expect(memoryCache.has("user-id", "files/photos")).toBe(false);
            expect(memoryCache.get("user-id", "files/renamed")).toBe(bufferMap);
            expect(directoryCache.has("user-id", "files/photos")).toBe(false);
            expect(directoryCache.get("user-id", "files/renamed")).toEqual(directory);
            expect(ftpService.dir).toHaveBeenCalledWith({ dir: "files", authUser });
        });

        it("should return the updated directory and clear folder caches", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const directory = { hash: "hash" };
            memoryCache.set("user-id", "files/photos", new Map());
            directoryCache.set("user-id", "files/photos", directory);
            const entries: FtpEntry[] = [{ name: "photos", type: "DIR" }];
            const list = vi.fn().mockResolvedValue([]);
            ftpService.delete.mockImplementation(async ({ onStart, onEntry, onComplete }) => {
                await onStart(entries[0]);
                await onEntry(entries[0]);
                await onComplete({ list });
            });
            await expect(ftpFacade.delete({ dir: "files", entries, authUser })).resolves.toEqual({
                hash: expect.any(String),
                data: []
            });
            expect(list).toHaveBeenCalledOnce();
            expect(ftpService.dir).not.toHaveBeenCalled();
            expect(memoryCache.has("user-id", "files/photos")).toBe(false);
            expect(directoryCache.has("user-id", "files/photos")).toBe(false);
        });

        it("should propagate a partial failure and invalidate the directory cache", async () => {
            const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["FTP"] as Role[] };
            const entries: FtpEntry[] = [
                { name: "first.txt", type: "FILE" },
                { name: "second.txt", type: "FILE" }
            ];
            directoryCache.set("user-id", "files", { hash: "old-hash" });
            ftpService.delete.mockImplementation(async ({ onEntry }) => {
                await onEntry(entries[0]);
                throw new Error("FTP error");
            });
            await expect(ftpFacade.delete({ dir: "files", entries, authUser })).rejects.toThrow("FTP error");
            expect(directoryCache.has("user-id", "files")).toBe(false);
            expect(ftpService.dir).not.toHaveBeenCalled();
        });
    });
});
