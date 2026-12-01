import { DatabaseError } from "pg-protocol";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ApiError from "../../../../../src/utils/error/api-error.js";
import FTP_QUEUE_CONTEXT from "../../../../../src/utils/connection/ftp/manager/ftp-queue-context.js";
import DefaultFtpOperationsService from "../../../../../src/services/impl/default-ftp-operations-service.js";
import DefaultSftpMonitorService from "../../../../../src/services/impl/default-sftp-monitor-service.js";
import FtpPooledConnectionManager from "../../../../../src/utils/connection/ftp/manager/impl/ftp-pooled-connection-manager.js";

const LOGGER = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../../../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => LOGGER } }));

const testEnvironment = vi.hoisted(() => ({
    ftpMaxConnections: 100,
    ftpMaxTransfers: 16,
    ftpIdleTimeout: 15 * 60 * 1000,
    ftpScaleWait: 5000,
    protectedUsers: {},
    ftpWatcherPoolMin: 1,
    ftpWatcherPoolMax: 1,
    ftpInteractivePoolMin: 1,
    ftpInteractivePoolMax: 1,
    ftpThumbnailPoolMin: 0,
    ftpThumbnailPoolMax: 1,
    ftpTransferPoolMin: 1,
    ftpTransferPoolMax: 4
}));

vi.mock("../../../../../src/config/environment.js", () => ({ default: testEnvironment }));

const authUser = { id: "user-id", username: "ronin" };
const sftpMonitorService = { waitUntilReady: vi.fn(async () => {}) };

describe("FtpPooledConnectionManager", () => {
    let clients;
    let createClient;
    let closeClient;
    let manager;

    beforeEach(() => {
        sftpMonitorService.waitUntilReady.mockClear();
        sftpMonitorService.waitUntilReady.mockImplementation(async () => {});
        Object.assign(testEnvironment, {
            ftpMaxConnections: 100,
            ftpMaxTransfers: 16,
            ftpIdleTimeout: 15 * 60 * 1000,
            ftpScaleWait: 5000,
            protectedUsers: {},
            ftpWatcherPoolMin: 1,
            ftpWatcherPoolMax: 1,
            ftpInteractivePoolMin: 1,
            ftpInteractivePoolMax: 1,
            ftpThumbnailPoolMin: 0,
            ftpThumbnailPoolMax: 1,
            ftpTransferPoolMin: 1,
            ftpTransferPoolMax: 4
        });
        vi.useFakeTimers();
        clients = [];
        createClient = vi.fn(async () => {
            const client = Object.assign(new EventEmitter(), { id: clients.length, end: vi.fn() });
            clients.push(client);
            return client;
        });
        closeClient = vi.fn(async ({ client }) => client.end());
        manager = new FtpPooledConnectionManager({ createClient, closeClient, sftpMonitorService });
    });

    afterEach(async () => {
        await manager.closeAll();
        vi.useRealTimers();
    });

    it("should open one reserved connection for every pool", async () => {
        await manager.execute({ authUser, pool: "transfer", readOnly: true, callback: async () => undefined });
        expect(createClient).toHaveBeenCalledTimes(3);
        expect(createClient).toHaveBeenCalledWith({ ownerId: authUser.id });
    });

    it("waits for a blocked operation to be recorded while allowing directory navigation", async () => {
        const release = await manager.lockTransfer({ authUser, paths: ["files/a"], sharedPaths: [], treePaths: [] });
        const checkpoint = Promise.withResolvers();
        const onWait = vi.fn(() => checkpoint.promise);
        const mutation = vi.fn(async () => "written");
        const pending = FTP_QUEUE_CONTEXT.run({ onWait, onDisconnect: vi.fn() }, () => {
            return manager.execute({ authUser, pool: "transfer", paths: ["files/a"], callback: mutation });
        });

        await vi.advanceTimersByTimeAsync(0);
        expect(onWait).toHaveBeenCalledOnce();
        await expect(
            manager.execute({
                authUser,
                pool: "interactive",
                callback: async () => ["a"]
            })
        ).resolves.toEqual(["a"]);
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(mutation).not.toHaveBeenCalled();

        checkpoint.resolve();
        await expect(pending).resolves.toBe("written");
    });

    it("removes a failed queue checkpoint without scaling the pool or reporting a disconnect", async () => {
        const busy = Promise.withResolvers();
        const serving = manager.execute({ authUser, pool: "transfer", callback: () => busy.promise });
        await vi.advanceTimersByTimeAsync(0);
        const cause = new Error("PostgreSQL unavailable");
        const onConnectionFailure = vi.fn();
        const operationsService = new DefaultFtpOperationsService({ ftpOperationsModel: {} });
        const waiting = FTP_QUEUE_CONTEXT.run(
            {
                onWait: () => {
                    return operationsService.persistQueued({
                        userId: authUser.id,
                        type: "COPY",
                        persist: async () => {
                            throw cause;
                        }
                    });
                },
                onDisconnect: vi.fn()
            },
            () => {
                return manager.execute({ authUser, pool: "transfer", callback: vi.fn(), onConnectionFailure });
            }
        );

        try {
            await expect(waiting).rejects.toMatchObject({ code: "FTP_QUEUE_PERSISTENCE_FAILED", cause });
            await vi.advanceTimersByTimeAsync(testEnvironment.ftpScaleWait);
            expect(createClient).toHaveBeenCalledTimes(3);
            expect(onConnectionFailure).not.toHaveBeenCalled();
            expect(LOGGER.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    event: "database.operation.failed",
                    context: `User: ${authUser.id}\nOperation: COPY`,
                    error: cause
                })
            );
        } finally {
            busy.resolve();
            await serving;
        }
    });

    it("preserves the persistence error if the pool closes after assigning a connection", async () => {
        const busy = Promise.withResolvers();
        const first = manager.execute({ authUser, pool: "interactive", callback: () => busy.promise });
        await vi.advanceTimersByTimeAsync(0);

        const checkpoint = Promise.withResolvers();
        const cause = new ApiError({
            message: "No se pudo registrar la operación en cola",
            apiError: "FTP_QUEUE_PERSISTENCE_FAILED"
        });
        const onConnectionFailure = vi.fn();
        const onWait = vi.fn(() => checkpoint.promise);
        const list = vi.fn();
        const waiting = FTP_QUEUE_CONTEXT.run({ onWait, onDisconnect: vi.fn() }, () => {
            return manager.execute({ authUser, pool: "interactive", callback: list, onConnectionFailure });
        });
        const rejection = expect(waiting).rejects.toBe(cause);

        await vi.advanceTimersByTimeAsync(0);
        expect(onWait).toHaveBeenCalledOnce();
        busy.resolve();
        await first;
        await manager.closeAll();
        checkpoint.reject(cause);

        await rejection;
        expect(list).not.toHaveBeenCalled();
        expect(onConnectionFailure).not.toHaveBeenCalled();
    });

    it("rejects queued locks when the user's last SFTP connection closes", async () => {
        const release = await manager.lockTransfer({ authUser, paths: ["files/a"], sharedPaths: [], treePaths: [] });
        const onWait = vi.fn(async () => {});
        const onDisconnect = vi.fn();
        const onConnectionFailure = vi.fn();
        const pending = FTP_QUEUE_CONTEXT.run({ onWait, onDisconnect }, () => {
            return manager.lockTransfer({
                authUser,
                paths: ["files/a"],
                sharedPaths: [],
                treePaths: [],
                onConnectionFailure
            });
        });
        const rejection = expect(pending).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED" });

        await vi.advanceTimersByTimeAsync(0);
        expect(onWait).toHaveBeenCalledOnce();
        for (const client of clients) {
            client.emit("close");
        }

        await rejection;
        expect(onDisconnect).toHaveBeenCalledOnce();
        expect(onConnectionFailure).toHaveBeenCalledOnce();
        release();
    });

    it("reports connection failure when the initial pools cannot be opened", async () => {
        const error = new Error("connection refused");
        const onConnectionFailure = vi.fn();
        createClient.mockRejectedValue(error);
        await expect(
            manager.execute({ authUser, pool: "transfer", onConnectionFailure, callback: async () => {} })
        ).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED", status: 503, cause: error });
        expect(onConnectionFailure).toHaveBeenCalledOnce();
    });

    it("rejects an initial listing while the monitor is disconnected and opens the pools on retry", async () => {
        const monitor = new DefaultSftpMonitorService();
        manager = new FtpPooledConnectionManager({ createClient, closeClient, sftpMonitorService: monitor });
        const callback = vi.fn(async () => ["files"]);
        const request = { authUser, pool: "interactive", callback };

        await expect(manager.execute(request)).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED", status: 503 });
        expect(callback).not.toHaveBeenCalled();
        expect(createClient).not.toHaveBeenCalled();

        monitor.setReady({ ready: true });
        await expect(manager.execute(request)).resolves.toEqual(["files"]);
        expect(createClient).toHaveBeenCalledTimes(3);

        monitor.setReady({ ready: false });
        await expect(manager.execute(request)).resolves.toEqual(["files"]);
        expect(createClient).toHaveBeenCalledTimes(3);
    });

    it("notifies recovery after all initial pools open and after a lost connection is restored", async () => {
        const opening = deferred();
        const restoring = deferred();
        const recovery = deferred();
        const onPoolsReady = vi.fn(() => recovery.promise);
        const client = Object.assign(new EventEmitter(), { id: 0, end: vi.fn() });
        createClient.mockImplementationOnce(() => opening.promise);
        manager = new FtpPooledConnectionManager({ createClient, closeClient, sftpMonitorService, onPoolsReady });
        const execute = () => manager.execute({ authUser, pool: "interactive", callback: async () => {} });
        const first = execute();
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(3));
        expect(onPoolsReady).not.toHaveBeenCalled();
        opening.resolve(client);
        await first;
        await execute();
        expect(onPoolsReady).toHaveBeenCalledExactlyOnceWith({ ownerId: authUser.id });

        createClient.mockImplementationOnce(() => restoring.promise);
        const error = Object.assign(new Error("Connection closed"), { code: "ECONNRESET" });
        await expect(
            manager.execute({
                authUser,
                pool: "interactive",
                callback: async ({ client }) => {
                    client.emit("error", error);
                    throw error;
                }
            })
        ).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED", status: 503, cause: error });
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(4));
        expect(onPoolsReady).toHaveBeenCalledOnce();
        restoring.resolve(client);
        await vi.waitFor(() => expect(onPoolsReady).toHaveBeenCalledTimes(2));
        recovery.resolve();
    });

    it("reopens the user's pools after the connections closed while idle", async () => {
        await manager.closeAll();
        const onPoolsReady = vi.fn();
        manager = new FtpPooledConnectionManager({ createClient, closeClient, sftpMonitorService, onPoolsReady });
        await manager.touch({ authUser });
        for (const client of clients) {
            client.emit("close");
        }

        await expect(
            manager.execute({
                authUser,
                pool: "interactive",
                callback: ({ client }) => client.id
            })
        ).resolves.toBe(4);

        expect(createClient).toHaveBeenCalledTimes(6);
        expect(onPoolsReady).toHaveBeenCalledTimes(2);
    });

    it("rejects pending monitor waits when the manager closes", async () => {
        sftpMonitorService.waitUntilReady.mockImplementation(({ signal }) => {
            return new Promise((resolve, reject) => {
                signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
        });
        const operation = manager.execute({ authUser, pool: "interactive", callback: async () => undefined });
        const result = expect(operation).rejects.toMatchObject({ code: "FTP_MANAGER_CLOSED" });
        await vi.waitFor(() => expect(sftpMonitorService.waitUntilReady).toHaveBeenCalled());
        await manager.closeAll();
        await result;
        expect(createClient).not.toHaveBeenCalled();
    });

    it("propagates a connection failure while pool restoration waits for the monitor", async () => {
        await manager.execute({ authUser, pool: "interactive", callback: async () => undefined });
        const ready = deferred();
        sftpMonitorService.waitUntilReady.mockReturnValue(ready.promise);
        const error = Object.assign(new Error("Connection closed"), { code: "ECONNRESET" });
        await expect(
            manager.execute({
                authUser,
                pool: "interactive",
                callback: async ({ client }) => {
                    client.emit("error", error);
                    throw error;
                }
            })
        ).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED", status: 503, cause: error });
        expect(createClient).toHaveBeenCalledTimes(3);
        ready.resolve();
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(4));
    });

    it("should preserve the user session after a username change", async () => {
        await manager.execute({ authUser, pool: "transfer", readOnly: true, callback: async () => undefined });
        await manager.execute({
            authUser: { ...authUser, username: "renamed-user" },
            pool: "transfer",
            readOnly: true,
            callback: async () => undefined
        });
        expect(createClient).toHaveBeenCalledTimes(3);
        expect(createClient).toHaveBeenCalledWith({ ownerId: authUser.id });
    });

    it("should keep operations sequential within one connection", async () => {
        await manager.execute({ authUser, pool: "transfer", readOnly: true, callback: async () => undefined });
        const first = deferred();
        const calls = [];
        const firstOperation = manager.execute({
            authUser,
            pool: "watcher",
            callback: async () => {
                calls.push("first");
                await first.promise;
            }
        });
        await vi.waitFor(() => expect(calls).toEqual(["first"]));
        const secondOperation = manager.execute({
            authUser,
            pool: "watcher",
            callback: async () => calls.push("second")
        });
        await Promise.resolve();
        expect(calls).toEqual(["first"]);
        first.resolve();
        await Promise.all([firstOperation, secondOperation]);
        expect(calls).toEqual(["first", "second"]);
    });

    it("should scale transfer connections after the configured wait", async () => {
        const first = deferred();
        const firstOperation = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            callback: () => first.promise
        });
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(3));
        const secondOperation = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            callback: async () => "second"
        });
        await vi.advanceTimersByTimeAsync(5000);
        await expect(secondOperation).resolves.toBe("second");
        expect(createClient).toHaveBeenCalledTimes(4);
        await expect(
            manager.execute({
                authUser,
                pool: "transfer",
                readOnly: true,
                callback: async () => "reused"
            })
        ).resolves.toBe("reused");
        expect(createClient).toHaveBeenCalledTimes(4);
        first.resolve();
        await firstOperation;
    });

    it("keeps watcher and interactive available while four transfers run and queues a fifth", async () => {
        await manager.touch({ authUser });
        const pending = Array.from({ length: 5 }, () => deferred());
        const started = [];
        const transfers = pending.map((item, index) =>
            manager.execute({
                authUser,
                pool: "transfer",
                callback: async () => {
                    started.push(index);
                    await item.promise;
                }
            })
        );
        await vi.advanceTimersByTimeAsync(5000);
        await vi.waitFor(() => expect(started).toHaveLength(4));
        expect(createClient).toHaveBeenCalledTimes(6);
        await expect(
            manager.execute({ authUser, pool: "interactive", callback: async () => "interactive" })
        ).resolves.toBe("interactive");
        await expect(manager.execute({ authUser, pool: "watcher", callback: async () => "watcher" })).resolves.toBe(
            "watcher"
        );
        expect(started).toHaveLength(4);
        pending[started[0]].resolve();
        await vi.waitFor(() => expect(started).toHaveLength(5));
        pending.forEach((item) => item.resolve());
        await Promise.all(transfers);
        expect(createClient).toHaveBeenCalledTimes(6);
    });

    it("opens one thumbnail connection on demand and keeps it separate from navigation", async () => {
        await manager.touch({ authUser });
        expect(createClient).toHaveBeenCalledTimes(3);

        const busy = deferred();
        const first = manager.execute({ authUser, pool: "thumbnail", callback: () => busy.promise });
        await vi.advanceTimersByTimeAsync(0);
        expect(createClient).toHaveBeenCalledTimes(4);
        const callback = vi.fn(async () => "thumbnail");
        const waiting = manager.execute({ authUser, pool: "thumbnail", callback });
        await vi.advanceTimersByTimeAsync(testEnvironment.ftpScaleWait);
        expect(callback).not.toHaveBeenCalled();
        expect(createClient).toHaveBeenCalledTimes(4);
        await expect(manager.execute({ authUser, pool: "interactive", callback: async () => "listed" })).resolves.toBe(
            "listed"
        );

        busy.resolve();
        await expect(waiting).resolves.toBe("thumbnail");
        await first;
        expect(createClient).toHaveBeenCalledTimes(4);
    });

    it("reopens a disconnected idle thumbnail connection on the next request", async () => {
        const onPoolsReady = vi.fn();
        manager = new FtpPooledConnectionManager({ createClient, closeClient, sftpMonitorService, onPoolsReady });
        const thumbnail = () => {
            return manager.execute({ authUser, pool: "thumbnail", callback: async ({ client }) => client });
        };
        const first = await thumbnail();
        first.emit("close");
        await vi.advanceTimersByTimeAsync(0);
        expect(createClient).toHaveBeenCalledTimes(4);

        await expect(thumbnail()).resolves.not.toBe(first);
        expect(createClient).toHaveBeenCalledTimes(5);
        expect(onPoolsReady).toHaveBeenCalledOnce();
    });

    it("opens the configured minimum connections for the transfer pool", async () => {
        await manager.closeAll();
        vi.clearAllMocks();
        manager = await createConfiguredManager({ createClient, closeClient, environment: { ftpTransferPoolMin: 3 } });
        await manager.execute({ authUser, pool: "interactive", callback: async () => undefined });
        expect(createClient).toHaveBeenCalledTimes(5);
    });

    it("should identify failures while scaling a pool", async () => {
        const first = deferred();
        const firstOperation = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            callback: () => first.promise
        });
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(3));
        createClient.mockRejectedValueOnce(new Error("connection failed"));
        const onConnectionFailure = vi.fn();
        const scaling = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            onConnectionFailure,
            callback: async () => undefined
        });
        const rejected = expect(scaling).rejects.toMatchObject({ code: "FTP_POOL_SCALE_FAILED" });
        await vi.advanceTimersByTimeAsync(5000);
        await rejected;
        first.resolve();
        await firstOperation;
        expect(onConnectionFailure).not.toHaveBeenCalled();
    });

    it("should scale concurrent transfers up to three connections after the configured wait", async () => {
        const pending = [deferred(), deferred(), deferred()];
        const operations = pending.map((item) =>
            manager.execute({
                authUser,
                pool: "transfer",
                callback: () => item.promise
            })
        );
        await vi.advanceTimersByTimeAsync(5000);
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(5));
        pending.forEach((item) => item.resolve());
        await Promise.all(operations);
    });

    it("should omit internal checks while their exact path is write locked", async () => {
        const write = deferred();
        const writeOperation = manager.execute({
            authUser,
            pool: "transfer",
            paths: ["files/photo.jpg"],
            callback: () => write.promise
        });
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(3));
        await expect(
            manager.execute({
                authUser,
                pool: "watcher",
                paths: ["files/photo.jpg"],
                skipLocked: true,
                callback: async () => "checked"
            })
        ).resolves.toBeUndefined();
        write.resolve();
        await writeOperation;
    });

    it("keeps reserved paths locked for other operations until released by ID", async () => {
        await manager.reserveTransfer({ authUser, operationId: "move", paths: ["source/a"], treePaths: ["source/a"] });
        await manager.reserveTransfer({ authUser, operationId: "move", paths: ["target/a"], treePaths: [] });
        const calls = [];
        const waiting = manager.execute({
            authUser,
            pool: "interactive",
            paths: ["source/a/child"],
            callback: async () => calls.push("other")
        });
        await manager.execute({
            authUser,
            operationId: "move",
            pool: "interactive",
            paths: ["source/a/child", "target/a"],
            callback: async () => calls.push("owner")
        });
        expect(calls).toEqual(["owner"]);
        manager.releaseReservation({ authUser, operationId: "move" });
        await waiting;
        expect(calls).toEqual(["owner", "other"]);
    });

    it("does not bypass locks outside the operation reservation", async () => {
        await manager.reserveTransfer({ authUser, operationId: "move", paths: ["source/a"], treePaths: [] });
        const release = await manager.lockTransfer({ authUser, paths: ["source/b"], sharedPaths: [], treePaths: [] });
        const calls = [];
        const waiting = manager
            .lockTransfer({
                authUser,
                operationId: "move",
                paths: ["source/a", "source/b"],
                sharedPaths: [],
                treePaths: []
            })
            .then((unlock) => {
                calls.push("owner");
                unlock();
            });
        await Promise.resolve();
        expect(calls).toEqual([]);
        release();
        await waiting;
        expect(calls).toEqual(["owner"]);
        manager.releaseReservation({ authUser, operationId: "move" });
    });

    it("keeps reservations isolated by user and requires the matching operation ID", async () => {
        const otherUser = { id: "other-user" };
        await manager.reserveTransfer({ authUser, operationId: "move", paths: ["files/a"], treePaths: [] });
        await manager.reserveTransfer({ authUser: otherUser, operationId: "move", paths: ["files/a"], treePaths: [] });
        const calls = [];
        const waiting = manager.execute({
            authUser,
            pool: "interactive",
            paths: ["files/a"],
            callback: async () => calls.push("unreserved")
        });
        manager.releaseReservation({ authUser: otherUser, operationId: "move" });
        await manager.execute({
            authUser,
            operationId: "move",
            pool: "interactive",
            paths: ["files/a"],
            callback: async () => calls.push("owner")
        });
        expect(calls).toEqual(["owner"]);
        manager.releaseReservation({ authUser, operationId: "move" });
        manager.releaseReservation({ authUser, operationId: "move" });
        await waiting;
        expect(calls).toEqual(["owner", "unreserved"]);
    });

    it("rejects a queued reservation when the manager closes", async () => {
        await manager.reserveTransfer({ authUser, operationId: "first", paths: ["files/a"], treePaths: [] });
        const waiting = manager.reserveTransfer({ authUser, operationId: "second", paths: ["files/a"], treePaths: [] });
        const result = expect(waiting).rejects.toMatchObject({ code: "FTP_MANAGER_CLOSED" });
        await Promise.resolve();
        await manager.closeAll();
        await result;
    });

    it("does not release a reservation while an extension is waiting", async () => {
        await manager.reserveTransfer({ authUser, operationId: "move", paths: ["files/a"], treePaths: [] });
        const unlock = await manager.lockTransfer({ authUser, paths: ["files/b"], sharedPaths: [], treePaths: [] });
        const extension = manager.reserveTransfer({
            authUser,
            operationId: "move",
            paths: ["files/a", "files/b"],
            treePaths: []
        });
        await Promise.resolve();
        expect(() => manager.releaseReservation({ authUser, operationId: "move" })).toThrow(
            "La operación tiene una reserva pendiente"
        );
        unlock();
        await extension;
        manager.releaseReservation({ authUser, operationId: "move" });
    });

    it("should allow operations on different paths", async () => {
        await manager.touch({ authUser });
        const check = deferred();
        const calls = [];
        const checking = manager.execute({
            authUser,
            pool: "watcher",
            paths: ["files"],
            skipLocked: true,
            callback: async () => {
                calls.push("check");
                await check.promise;
            }
        });
        await vi.waitFor(() => expect(calls).toEqual(["check"]));
        const writing = manager.execute({
            authUser,
            pool: "transfer",
            paths: ["files/photos"],
            callback: async () => calls.push("write")
        });
        await vi.waitFor(() => expect(calls).toEqual(["check", "write"]));
        check.resolve();
        await Promise.all([checking, writing]);
        expect(calls).toEqual(["check", "write"]);
    });

    it("should allow shared locks on the same path", async () => {
        const first = deferred();
        const calls = [];
        const firstOperation = manager.execute({
            authUser,
            pool: "transfer",
            sharedPaths: ["files"],
            callback: async () => {
                calls.push("first");
                await first.promise;
            }
        });
        await vi.waitFor(() => expect(calls).toEqual(["first"]));
        const secondOperation = manager.execute({
            authUser,
            pool: "transfer",
            sharedPaths: ["files"],
            callback: async () => calls.push("second")
        });
        await vi.advanceTimersByTimeAsync(5000);
        await vi.waitFor(() => expect(calls).toEqual(["first", "second"]));
        first.resolve();
        await Promise.all([firstOperation, secondOperation]);
    });

    it("should queue an exclusive lock while the path is shared", async () => {
        const shared = deferred();
        const calls = [];
        const sharing = manager.execute({
            authUser,
            pool: "transfer",
            sharedPaths: ["files"],
            callback: async () => {
                calls.push("shared");
                await shared.promise;
            }
        });
        await vi.waitFor(() => expect(calls).toEqual(["shared"]));
        const exclusive = manager.execute({
            authUser,
            pool: "transfer",
            paths: ["files"],
            callback: async () => calls.push("exclusive")
        });
        await vi.advanceTimersByTimeAsync(5000);
        expect(calls).toEqual(["shared"]);
        shared.resolve();
        await Promise.all([sharing, exclusive]);
        expect(calls).toEqual(["shared", "exclusive"]);
    });

    it("should block reads and writes inside a deleted directory without blocking unrelated paths", async () => {
        const deletion = deferred();
        const calls = [];
        const deleting = manager.execute({
            authUser,
            pool: "transfer",
            paths: ["files/photos"],
            treePaths: ["files/photos"],
            callback: async () => {
                calls.push("delete");
                await deletion.promise;
            }
        });
        await vi.waitFor(() => expect(calls).toEqual(["delete"]));
        const reading = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            paths: ["files/photos/image.jpg"],
            callback: async () => calls.push("read")
        });
        const writing = manager.execute({
            authUser,
            pool: "transfer",
            paths: ["files/photos/new.txt"],
            callback: async () => calls.push("write")
        });
        await manager.execute({
            authUser,
            pool: "interactive",
            readOnly: true,
            paths: ["files/photos-other"],
            callback: async () => calls.push("unrelated")
        });
        expect(calls).toEqual(["delete", "unrelated"]);
        deletion.resolve();
        await Promise.all([deleting, reading, writing]);
        expect(calls).toContain("read");
        expect(calls).toContain("write");
    });

    it("should wait for an existing read inside a directory before deleting it", async () => {
        const read = deferred();
        const calls = [];
        const reading = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            paths: ["files/photos/image.jpg"],
            callback: async () => {
                calls.push("read");
                await read.promise;
            }
        });
        await vi.waitFor(() => expect(calls).toEqual(["read"]));
        const deleting = manager.execute({
            authUser,
            pool: "transfer",
            paths: ["files/photos"],
            treePaths: ["files/photos"],
            callback: async () => calls.push("delete")
        });
        await Promise.resolve();
        expect(calls).toEqual(["read"]);
        read.resolve();
        await Promise.all([reading, deleting]);
        expect(calls).toEqual(["read", "delete"]);
    });

    it("should limit active transfers independently from open connections", async () => {
        await manager.closeAll();
        vi.clearAllMocks();
        manager = await createConfiguredManager({
            createClient,
            closeClient,
            environment: { ftpMaxTransfers: 1 }
        });
        const first = deferred();
        const calls = [];
        const firstTransfer = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            transfer: true,
            callback: async () => {
                calls.push("first");
                await first.promise;
            }
        });
        await vi.waitFor(() => expect(calls).toEqual(["first"]));
        const secondTransfer = manager.execute({
            authUser,
            pool: "transfer",
            transfer: true,
            callback: async () => calls.push("second")
        });
        await Promise.resolve();
        expect(calls).toEqual(["first"]);
        first.resolve();
        await Promise.all([firstTransfer, secondTransfer]);
        expect(calls).toEqual(["first", "second"]);
    });

    it("should identify operations cancelled by a manager shutdown", async () => {
        await manager.closeAll();
        vi.clearAllMocks();
        manager = await createConfiguredManager({
            createClient,
            closeClient,
            environment: { ftpMaxTransfers: 1 }
        });
        const first = deferred();
        const running = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            transfer: true,
            callback: () => first.promise
        });
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(3));
        const queued = manager.execute({
            authUser,
            pool: "transfer",
            transfer: true,
            callback: async () => undefined
        });
        const rejection = expect(queued).rejects.toMatchObject({ code: "FTP_MANAGER_CLOSED" });
        await manager.closeAll();
        await rejection;
        first.resolve();
        await running;
    });

    it("should close inactive sessions only after active operations finish", async () => {
        const operation = deferred();
        const running = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            callback: () => operation.promise
        });
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(3));
        await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
        expect(closeClient).not.toHaveBeenCalled();
        operation.resolve();
        await running;
        await vi.waitFor(() => expect(closeClient).toHaveBeenCalledTimes(3));
        expect(manager.isActive({ ownerId: authUser.id })).toBe(false);
    });

    it("should retain protected base pools without keeping expanded connections", async () => {
        await manager.closeAll();
        vi.clearAllMocks();
        manager = await createConfiguredManager({
            createClient,
            closeClient,
            environment: { protectedUsers: { [authUser.id]: { ftp: 6 } } }
        });
        const first = deferred();
        const firstOperation = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            callback: () => first.promise
        });
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(3));
        const secondOperation = manager.execute({
            authUser,
            pool: "transfer",
            readOnly: true,
            callback: async () => undefined
        });
        await vi.advanceTimersByTimeAsync(5000);
        await secondOperation;
        first.resolve();
        await firstOperation;
        expect(createClient).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
        await vi.waitFor(() => expect(closeClient).toHaveBeenCalledOnce());
        expect(manager.isActive({ ownerId: authUser.id })).toBe(false);
    });

    it("should reserve the configured global positions for protected users", async () => {
        await manager.closeAll();
        vi.clearAllMocks();
        manager = await createConfiguredManager({
            createClient,
            closeClient,
            environment: { ftpMaxConnections: 7, protectedUsers: { "admin-id": { ftp: 4 } } }
        });
        const read = deferred();
        const running = manager.execute({ authUser, pool: "transfer", readOnly: true, callback: () => read.promise });
        await vi.waitFor(() => expect(createClient).toHaveBeenCalledTimes(3));
        let settled = false;
        const queued = manager
            .execute({ authUser, pool: "transfer", readOnly: true, callback: async () => "completed" })
            .finally(() => {
                settled = true;
            });
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(createClient).toHaveBeenCalledTimes(3);
        read.resolve();
        await running;
        await expect(queued).resolves.toBe("completed");
        expect(createClient).toHaveBeenCalledTimes(3);
    });

    it("should renew foreground activity without acquiring another connection", async () => {
        await manager.touch({ authUser });
        expect(createClient).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(14 * 60 * 1000);
        await manager.touch({ authUser });
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
        expect(closeClient).not.toHaveBeenCalled();
        expect(manager.isActive({ ownerId: authUser.id })).toBe(true);
    });

    it.each([
        Object.assign(new DatabaseError("database connection lost", 0, "error"), { code: "08006" }),
        Object.assign(new Error("database socket closed"), { code: "ECONNRESET" })
    ])("does not invalidate an SFTP connection for a callback's database failure: %s", async (error) => {
        const onConnectionFailure = vi.fn();
        await expect(
            manager.execute({
                authUser,
                pool: "transfer",
                onConnectionFailure,
                callback: async () => {
                    throw error;
                }
            })
        ).rejects.toBe(error);
        expect(onConnectionFailure).not.toHaveBeenCalled();
        expect(closeClient).not.toHaveBeenCalled();
        expect(createClient).toHaveBeenCalledTimes(3);
    });

    it("keeps a subtree request behind an earlier queued shared-path request", async () => {
        const releaseGate = await manager.lockTransfer({ authUser, paths: ["gate"], sharedPaths: [], treePaths: [] });
        const earlier = manager.lockTransfer({
            authUser,
            paths: ["gate"],
            sharedPaths: ["parent/child"],
            treePaths: []
        });
        await vi.advanceTimersByTimeAsync(0);
        const granted = vi.fn();
        const later = manager
            .lockTransfer({ authUser, paths: [], sharedPaths: [], treePaths: ["parent"] })
            .then((release) => {
                granted();
                return release;
            });
        await vi.advanceTimersByTimeAsync(0);
        expect(granted).not.toHaveBeenCalled();
        releaseGate();
        const releaseEarlier = await earlier;
        await vi.advanceTimersByTimeAsync(0);
        expect(granted).not.toHaveBeenCalled();
        releaseEarlier();
        const releaseLater = await later;
        expect(granted).toHaveBeenCalledOnce();
        releaseLater();
    });

    it("should replace a connection invalidated by a network error", async () => {
        await manager.touch({ authUser });
        await expect(
            manager.execute({
                authUser,
                pool: "watcher",
                callback: async ({ client }) => {
                    const error = new Error("connection lost");
                    error.code = "ECONNRESET";
                    client.emit("error", error);
                    throw error;
                }
            })
        ).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED", status: 503, cause: { code: "ECONNRESET" } });
        expect(createClient).toHaveBeenCalledTimes(4);
        await expect(
            manager.execute({
                authUser,
                pool: "watcher",
                callback: async ({ client }) => client.id
            })
        ).resolves.toBe(3);
    });

    it("propagates the original error and logs a failed pool restoration", async () => {
        await manager.touch({ authUser });
        const restoreError = new Error("connection failed");
        createClient.mockRejectedValueOnce(restoreError);
        await expect(
            manager.execute({
                authUser,
                pool: "watcher",
                callback: async ({ client }) => {
                    const error = new Error("connection lost");
                    error.code = "ECONNRESET";
                    client.emit("error", error);
                    throw error;
                }
            })
        ).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED", status: 503, cause: { code: "ECONNRESET" } });
        await vi.waitFor(() => {
            expect(LOGGER.error).toHaveBeenCalledWith(
                expect.objectContaining({ message: "SFTP pool restoration failed", error: restoreError })
            );
        });
    });

    it("should identify failures while closing a connection", async () => {
        await manager.touch({ authUser });
        closeClient.mockRejectedValue(new Error("close failed"));
        await expect(manager.closeAll()).rejects.toMatchObject({ code: "FTP_CONNECTION_CLOSE_FAILED" });
        closeClient.mockResolvedValue(undefined);
    });

    it("should reject invalid protected user reservations with an API error", async () => {
        await manager.closeAll();
        testEnvironment.protectedUsers = { [authUser.id]: { ftp: 1 } };
        vi.resetModules();
        await expect(
            import("../../../../../src/utils/connection/ftp/manager/impl/ftp-pooled-connection-manager.js")
        ).rejects.toMatchObject({
            name: "ApiError",
            code: "FTP_CONFIGURATION_INVALID"
        });
    });

    it.each([
        ["ftpWatcherPoolMax", 2],
        ["ftpInteractivePoolMax", 2],
        ["ftpThumbnailPoolMax", 2],
        ["ftpTransferPoolMax", 5]
    ])("rejects %s above the per-user limit", async (key, value) => {
        await manager.closeAll();
        testEnvironment[key] = value;
        vi.resetModules();
        await expect(
            import("../../../../../src/utils/connection/ftp/manager/impl/ftp-pooled-connection-manager.js")
        ).rejects.toMatchObject({ code: "FTP_CONFIGURATION_INVALID" });
    });

    it("rejects opening a thumbnail connection at session startup", async () => {
        await manager.closeAll();
        testEnvironment.ftpThumbnailPoolMin = 1;
        vi.resetModules();
        await expect(
            import("../../../../../src/utils/connection/ftp/manager/impl/ftp-pooled-connection-manager.js")
        ).rejects.toMatchObject({ code: "FTP_CONFIGURATION_INVALID" });
    });

    it("should reject invalid pool limits with an API error", async () => {
        await manager.closeAll();
        testEnvironment.ftpMaxConnections = 2;
        vi.resetModules();
        await expect(
            import("../../../../../src/utils/connection/ftp/manager/impl/ftp-pooled-connection-manager.js")
        ).rejects.toMatchObject({
            name: "ApiError",
            code: "FTP_CONFIGURATION_INVALID"
        });
    });
});

async function createConfiguredManager({ createClient, closeClient, environment }) {
    Object.assign(testEnvironment, environment);
    vi.resetModules();
    const { default: ConfiguredFtpPooledConnectionManager } =
        await import("../../../../../src/utils/connection/ftp/manager/impl/ftp-pooled-connection-manager.js");
    return new ConfiguredFtpPooledConnectionManager({ createClient, closeClient, sftpMonitorService });
}

function deferred() {
    let resolve;
    const promise = new Promise((promiseResolve) => {
        resolve = promiseResolve;
    });
    return { promise, resolve };
}
