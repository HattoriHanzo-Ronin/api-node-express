import type { FtpEntry, FtpTransferEntry } from "../../src/types/ftp/ftp-service.js";
import type { Role } from "../../src/types/user-roles/user-roles-model.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PassThrough, Readable, Writable } from "node:stream";
import { createServer } from "node:http";

const authUser = { id: "user-id", roles: ["FTP"] as Role[] };
const sftpMonitorService = {
    setReady: vi.fn(),
    receive: vi.fn(),
    waitUntilReady: vi.fn(async () => {}),
    consume: vi.fn()
};
const logger = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => logger } }));
const { mockClient, mockCloseClient } = vi.hoisted(() => ({
    mockClient: {
        list: vi.fn(),
        exists: vi.fn(),
        get: vi.fn(),
        stat: vi.fn(),
        createReadStream: vi.fn(),
        createWriteStream: vi.fn(),
        mkdir: vi.fn(),
        rename: vi.fn(),
        put: vi.fn(),
        fastPut: vi.fn(),
        fastGet: vi.fn(),
        delete: vi.fn(),
        rmdir: vi.fn(),
        on: vi.fn(),
        removeListener: vi.fn()
    },
    mockCloseClient: vi.fn()
}));

vi.mock("../../src/utils/connection/ftp/ftp-client.js", () => ({
    default: { getClient: vi.fn(async () => mockClient), closeClient: mockCloseClient }
}));

vi.mock("../../src/config/environment.js", () => ({
    default: {
        thumbnailGeneratorUrl: "http://thumbnail-generator:3000",
        sftpMonitorEventWindow: 1000,
        sftpMonitorEventRetention: 30000,
        sftpMonitorMaxEvents: 1000,
        ftpMaxConnections: 100,
        ftpMaxTransfers: 16,
        ftpIdleTimeout: 15 * 60 * 1000,
        ftpScaleWait: 1,
        protectedUsers: {},
        ftpWatcherPoolMin: 1,
        ftpWatcherPoolMax: 1,
        ftpInteractivePoolMin: 1,
        ftpInteractivePoolMax: 1,
        ftpThumbnailPoolMin: 0,
        ftpThumbnailPoolMax: 1,
        ftpTransferPoolMin: 1,
        ftpTransferPoolMax: 4,
        ftpMediaSessionTimeout: 60_000,
        ftpTransferSessionTimeout: 15 * 60_000,
        ftpMaxUploadChunkSize: 0,
        ftpDownloadReadBufferSize: 10 * 1024 * 1024,
        ftpUploadWriteBufferSize: 50 * 1024 * 1024,
        ftpMaxThumbnailSize: 5 * 1024 * 1024
    }
}));

import FtpClient from "../../src/utils/connection/ftp/ftp-client.js";
import FtpPooledConnectionManager from "../../src/utils/connection/ftp/manager/impl/ftp-pooled-connection-manager.js";
import FtpService from "../../src/services/impl/default-ftp-service.js";
import DefaultSftpMonitorService from "../../src/services/impl/default-sftp-monitor-service.js";

describe("FtpService", () => {
    let ftpConnectionManager: FtpPooledConnectionManager;
    let ftpService: FtpService;

    beforeEach(() => {
        vi.clearAllMocks();
        sftpMonitorService.consume.mockReset();
        ftpConnectionManager = new FtpPooledConnectionManager({ sftpMonitorService });
        ftpService = new FtpService({ ftpConnectionManager, sftpMonitorService });
        mockClient.list.mockResolvedValue([]);
        mockClient.exists.mockResolvedValue("d");
        mockClient.createWriteStream.mockImplementation(
            () =>
                new Writable({
                    write(chunk, encoding, callback) {
                        callback();
                    }
                })
        );
    });

    afterEach(async () => {
        await ftpConnectionManager.closeAll();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("records pool saturation once while operations wait and resumes them", async () => {
        let release = () => {};
        const hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        const firstStarted = vi.fn();
        const first = ftpConnectionManager.execute({
            authUser,
            pool: "interactive",
            callback: async () => {
                firstStarted();
                await hold;
            }
        });
        await vi.waitFor(() => expect(firstStarted).toHaveBeenCalledOnce());
        const secondStarted = vi.fn();
        const second = ftpConnectionManager.execute({
            authUser,
            pool: "interactive",
            callback: async () => {
                secondStarted();
            }
        });
        const third = ftpConnectionManager.execute({ authUser, pool: "interactive", callback: async () => {} });
        await vi.waitFor(() => {
            return expect(logger.info).toHaveBeenCalledWith(
                expect.objectContaining({
                    event: "sftp.pool.saturated",
                    context: "User: user-id\nPool: interactive\nLimit: 1\nWaiting operations: 1"
                })
            );
        });
        expect(logger.info.mock.calls.filter(([event]) => event.event === "sftp.pool.saturated")).toHaveLength(1);
        expect(secondStarted).not.toHaveBeenCalled();
        release();
        await Promise.all([first, second, third]);
        expect(secondStarted).toHaveBeenCalledOnce();
    });

    it("serializes watcher requests without reporting ordinary pool saturation", async () => {
        await ftpConnectionManager.execute({ authUser, pool: "interactive", callback: async () => {} });
        let release = () => {};
        const hold = new Promise<void>((resolve) => {
            release = resolve;
        });
        const firstStarted = vi.fn();
        const first = ftpConnectionManager.execute({
            authUser,
            pool: "watcher",
            callback: async () => {
                firstStarted();
                await hold;
            }
        });
        await vi.waitFor(() => expect(firstStarted).toHaveBeenCalledOnce());
        const secondStarted = vi.fn();
        const second = ftpConnectionManager.execute({
            authUser,
            pool: "watcher",
            callback: async () => {
                secondStarted();
            }
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(secondStarted).not.toHaveBeenCalled();
        expect(logger.info.mock.calls.filter(([event]) => event.event === "sftp.pool.saturated")).toHaveLength(0);
        release();
        await Promise.all([first, second]);
        expect(secondStarted).toHaveBeenCalledOnce();
    });

    describe("dir", () => {
        it("should list ftp resources", async () => {
            const modifyTime = new Date("2026-09-20T10:00:00.000Z");
            mockClient.list.mockResolvedValue([
                { name: "docs", type: "d", size: 0, modifyTime },
                { name: "file.txt", type: "-", size: 128, modifyTime },
                { name: "photo.jpg", type: "-", size: 256, modifyTime }
            ]);
            await expect(ftpService.dir({ dir: "files", authUser })).resolves.toEqual([
                { name: "docs", type: "d", size: 0, modifyTime },
                { name: "file.txt", type: "-", size: 128, modifyTime },
                { name: "photo.jpg", type: "-", size: 256, modifyTime }
            ]);
            expect(FtpClient.getClient).toHaveBeenCalledWith({ ownerId: authUser.id });
            expect(mockClient.list).toHaveBeenCalledWith("files");
        });

        it("uses separate connections for listings and background watching", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            await ftpService.dir({ dir: "files", authUser });
            await ftpService.dir({ dir: "files", authUser, watcher: true });
            await ftpService.dir({ dir: "files", authUser, pool: "transfer" });
            expect(execute).toHaveBeenNthCalledWith(
                1,
                expect.objectContaining({ pool: "interactive", readOnly: true })
            );
            expect(execute).toHaveBeenNthCalledWith(2, expect.objectContaining({ pool: "watcher", skipLocked: true }));
            expect(execute).toHaveBeenNthCalledWith(3, expect.objectContaining({ pool: "transfer", readOnly: true }));
        });

        it("lists for a transfer while the interactive connection is occupied", async () => {
            let release = () => {};
            const hold = new Promise<void>((resolve) => {
                release = resolve;
            });
            const started = vi.fn();
            const interactive = ftpConnectionManager.execute({
                authUser,
                pool: "interactive",
                callback: async () => {
                    started();
                    await hold;
                }
            });
            await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
            const completed = vi.fn();
            const listing = ftpService.dir({ dir: "files", authUser, pool: "transfer" }).then((result) => {
                completed();
                return result;
            });
            try {
                await vi.waitFor(() => expect(completed).toHaveBeenCalledOnce());
                await expect(listing).resolves.toEqual([]);
            } finally {
                release();
                await Promise.all([interactive, listing]);
            }
        });

        it("should use the directory normalized by the schema", async () => {
            await ftpService.dir({ dir: ".", authUser });
            expect(mockClient.list).toHaveBeenCalledWith(".");
        });

        it("reports the transfer pool when a thumbnail listing fails", async () => {
            const error = new Error("ftp down");
            mockClient.list.mockRejectedValue(error);
            await expect(ftpService.dir({ dir: "files", authUser, pool: "transfer" })).rejects.toThrow(
                "Error al listar la carpeta"
            );
            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    context: "Error code: FTP_DIR_FAILED\nUser: user-id\nDirectory: files\nPool: transfer",
                    error
                })
            );
        });

        it("logs the original SFTP disconnect once when listing a directory", async () => {
            const pending = Promise.withResolvers<[]>();
            const failure = new Error("Socket closed");
            mockClient.list.mockReturnValueOnce(pending.promise);
            const listing = expect(ftpService.dir({ dir: "files", authUser })).rejects.toMatchObject({
                code: "FTP_POOL_RESTORE_FAILED",
                status: 503,
                message: "Servidor desconectado"
            });
            await vi.waitFor(() => expect(mockClient.list).toHaveBeenCalledOnce());

            try {
                for (const [, onError] of mockClient.on.mock.calls.filter(([event]) => event === "error")) {
                    onError(failure);
                }

                await listing;
                expect(logger.error).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({
                        event: "sftp.operation.failed",
                        context: "Error code: FTP_DIR_FAILED\nUser: user-id\nDirectory: files\nPool: interactive",
                        error: expect.objectContaining({ code: "FTP_POOL_RESTORE_FAILED", cause: failure })
                    })
                );
            } finally {
                pending.resolve([]);
            }
        });

        it("should translate list errors", async () => {
            const error = new Error("ftp down");
            mockClient.list.mockRejectedValue(error);
            await expect(ftpService.dir({ dir: "files", authUser })).rejects.toThrow("Error al listar la carpeta");
            expect(logger.error).toHaveBeenCalledOnce();
            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: "SFTP operation failed",
                    context: "Error code: FTP_DIR_FAILED\nUser: user-id\nDirectory: files\nPool: interactive",
                    error
                })
            );
        });
    });

    describe("getThumbnails", () => {
        const media = Buffer.from("0123456789".repeat(10));
        const thumbnail = Buffer.from("RIFF\x04\x00\x00\x00WEBP");

        beforeEach(() => {
            vi.clearAllMocks();
            mockClient.stat.mockResolvedValue({ size: media.length });
            mockClient.createReadStream.mockImplementation((remote, { start, end }) =>
                Readable.from(media.subarray(start, end + 1))
            );
        });

        it("records an unexpected thumbnail service failure", async () => {
            vi.stubGlobal(
                "fetch",
                vi.fn(async () => new Response(null, { status: 503 }))
            );
            const callback = vi.fn();
            await ftpService.getThumbnails({ dir: "media", names: ["photo.PNG"], authUser, callback });
            expect(callback).toHaveBeenCalledWith({ name: "photo.PNG", thumbnail: null });
            expect(logger.warn).toHaveBeenCalledWith(
                expect.objectContaining({
                    event: "background.failed",
                    context: expect.stringMatching(/^User: user-id\nBatch: [a-f0-9-]+\nHTTP status: 503$/s)
                })
            );
        });

        it("does not notify the generator when no thumbnail request was dispatched", async () => {
            mockClient.stat.mockResolvedValue({ size: 0 });
            vi.stubGlobal("fetch", vi.fn());
            await ftpService.getThumbnails({ dir: "media", names: ["empty.png"], authUser, callback: vi.fn() });
            expect(fetch).not.toHaveBeenCalled();
        });

        it("delegates thumbnail generation to the isolated service", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            vi.stubGlobal(
                "fetch",
                vi.fn(() => Promise.resolve(new Response(thumbnail)))
            );
            const thumbnails = new Map();
            await ftpService.getThumbnails({
                dir: "media",
                names: ["photo.PNG", "video.mp4"],
                authUser,
                callback: async ({ name, thumbnail: result }) => {
                    thumbnails.set(name, result);
                }
            });
            expect(thumbnails).toEqual(
                new Map([
                    ["photo.PNG", thumbnail],
                    ["video.mp4", thumbnail]
                ])
            );
            expect(fetch).toHaveBeenCalledTimes(3);
            const registration = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
            const batchId = registration.id;
            expect(registration).toEqual({
                id: expect.any(String),
                userId: "user-id",
                files: [
                    { id: expect.any(String), size: 100 },
                    { id: expect.any(String), size: 100 }
                ]
            });
            expect(vi.mocked(fetch).mock.calls[0][0]).toBe("http://thumbnail-generator:3000/thumbnail/batches");
            for (const [url, options] of vi.mocked(fetch).mock.calls.slice(1)) {
                expect(url).toMatch(/^http:\/\/thumbnail-generator:3000\/thumbnail\/[\da-f-]{36}$/);
                expect(options).toEqual({
                    method: "POST",
                    headers: { "X-Thumbnail-Batch-Id": batchId },
                    signal: expect.any(AbortSignal)
                });
            }
            const id = registration.files[0].id;
            const expiredStream = new PassThrough() as PassThrough & import("node:http").ServerResponse;
            await ftpService.streamMedia({ id, method: "GET", stream: expiredStream });
            expect(expiredStream.statusCode).toBe(204);
            expect(expiredStream.writableEnded).toBe(true);
            expect(execute).toHaveBeenCalledWith(expect.objectContaining({ pool: "thumbnail", readOnly: true }));
        });

        it("streams registered media ranges while thumbnail generation is active", async () => {
            vi.stubGlobal(
                "fetch",
                vi.fn(async (url) => {
                    if (url.endsWith("/batches")) {
                        return new Response(null, { status: 204 });
                    }

                    const id = url.split("/").at(-1);
                    const output = new PassThrough() as PassThrough & import("node:http").ServerResponse;
                    const chunks: Buffer[] = [];
                    output.writeHead = vi.fn();
                    output.on("data", (chunk) => chunks.push(chunk));
                    await ftpService.streamMedia({ id, range: "bytes=0-9", method: "GET", stream: output });
                    expect(Buffer.concat(chunks)).toEqual(media.subarray(0, 10));
                    expect(output.writeHead).toHaveBeenCalledWith(206, {
                        "Accept-Ranges": "bytes",
                        "Content-Length": 10,
                        "Content-Range": expect.stringMatching(/^bytes 0-9\/\d+$/)
                    });
                    return new Response(thumbnail);
                })
            );
            const callback = vi.fn();
            await ftpService.getThumbnails({ dir: "media", names: ["photo.PNG"], authUser, callback });
            expect(callback).toHaveBeenCalledWith({ name: "photo.PNG", thumbnail });
            expect(mockClient.createReadStream).toHaveBeenCalledWith("media/photo.PNG", { start: 0, end: 9 });
        });

        it("aborts the media stream when the thumbnail connection closes", async () => {
            const source = new PassThrough();
            const output = new PassThrough() as PassThrough & import("node:http").ServerResponse;
            output.writeHead = vi.fn();
            mockClient.createReadStream.mockReturnValueOnce(source);
            const streamed = Promise.withResolvers<void>();
            vi.stubGlobal(
                "fetch",
                vi.fn(async (url: string) => {
                    if (url.endsWith("/batches")) {
                        return new Response(null, { status: 204 });
                    }

                    const id = url.split("/").at(-1)!;
                    try {
                        await ftpService.streamMedia({ id, method: "GET", stream: output });
                    } catch (error) {
                        streamed.resolve();
                        throw error;
                    }

                    return new Response(null, { status: 204 });
                })
            );
            const callback = vi.fn();
            const rejected = expect(
                ftpService.getThumbnails({ dir: "media", names: ["photo.PNG"], authUser, callback })
            ).rejects.toMatchObject({ code: "FTP_THUMBNAIL_FAILED" });
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalled());
            const close = mockClient.on.mock.calls.filter(([event]) => event === "close").at(-1)?.[1];
            expect(close).toBeDefined();
            close();
            await rejected;
            await streamed.promise;

            expect(source.destroyed).toBe(true);
            expect(output.destroyed).toBe(true);
            expect(callback).not.toHaveBeenCalled();
        });

        it("waits for all thumbnail requests when a callback fails", async () => {
            let releaseSecond = () => {};
            const secondPending = new Promise<void>((resolve) => {
                releaseSecond = resolve;
            });
            let requests = 0;
            vi.stubGlobal(
                "fetch",
                vi.fn(async (url: string) => {
                    if (url.endsWith("/batches")) {
                        return new Response(null, { status: 204 });
                    }

                    requests += 1;
                    if (requests === 2) {
                        await secondPending;
                    }

                    return new Response(thumbnail);
                })
            );
            const operation = ftpService.getThumbnails({
                dir: "media",
                names: ["first.png", "second.png"],
                authUser,
                callback: async ({ name }) => {
                    if (name === "first.png") {
                        throw new Error("Callback failed");
                    }
                }
            });
            const rejected = expect(operation).rejects.toThrow("Error al generar las miniaturas");
            await vi.waitFor(() => expect(requests).toBe(2));
            expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/batches"))).toBe(true);
            releaseSecond();
            await rejected;
            expect(fetch).toHaveBeenCalledTimes(3);
        });

        it("accepts an early consumer close without hiding source errors", async () => {
            const source = new PassThrough();
            mockClient.createReadStream.mockReturnValue(source);
            vi.stubGlobal(
                "fetch",
                vi.fn(async (url) => {
                    if (url.endsWith("/batches")) {
                        return new Response(null, { status: 204 });
                    }

                    const id = url.split("/").at(-1);
                    const output = new PassThrough() as PassThrough & import("node:http").ServerResponse;
                    output.writeHead = vi.fn();
                    const pending = ftpService.streamMedia({ id, method: "GET", stream: output });
                    output.destroy();
                    await expect(pending).resolves.toBeUndefined();
                    expect(source.destroyed).toBe(true);
                    return new Response(thumbnail);
                })
            );
            await ftpService.getThumbnails({ dir: "media", names: ["photo.PNG"], authUser, callback: vi.fn() });
        });

        it("propagates an SFTP source failure during media streaming", async () => {
            const source = new PassThrough();
            const error = new Error("SFTP source failed");
            mockClient.createReadStream.mockReturnValue(source);
            vi.stubGlobal(
                "fetch",
                vi.fn(async (url) => {
                    if (url.endsWith("/batches")) {
                        return new Response(null, { status: 204 });
                    }

                    const id = url.split("/").at(-1);
                    const output = new PassThrough() as PassThrough & import("node:http").ServerResponse;
                    output.writeHead = vi.fn();
                    const pending = ftpService.streamMedia({ id, method: "GET", stream: output });
                    source.destroy(error);
                    await expect(pending).rejects.toBe(error);
                    return new Response(thumbnail);
                })
            );
            await ftpService.getThumbnails({ dir: "media", names: ["photo.PNG"], authUser, callback: vi.fn() });
        });

        it("propagates a prematurely closed SFTP source", async () => {
            const source = new PassThrough();
            mockClient.createReadStream.mockReturnValue(source);
            vi.stubGlobal(
                "fetch",
                vi.fn(async (url) => {
                    if (url.endsWith("/batches")) {
                        return new Response(null, { status: 204 });
                    }

                    const id = url.split("/").at(-1);
                    const output = new PassThrough() as PassThrough & import("node:http").ServerResponse;
                    output.writeHead = vi.fn();
                    const pending = ftpService.streamMedia({ id, method: "GET", stream: output });
                    source.destroy();
                    await expect(pending).rejects.toMatchObject({ code: "ERR_STREAM_PREMATURE_CLOSE" });
                    return new Response(thumbnail);
                })
            );
            await ftpService.getThumbnails({ dir: "media", names: ["photo.PNG"], authUser, callback: vi.fn() });
        });

        it("records an unexpected thumbnail HTTP failure and continues with the remaining files", async () => {
            let requests = 0;
            vi.stubGlobal(
                "fetch",
                vi.fn(async (url: string) => {
                    if (url.endsWith("/batches")) {
                        return new Response(null, { status: 204 });
                    }

                    requests += 1;
                    return requests === 1 ? new Response("Bad gateway", { status: 502 }) : new Response(thumbnail);
                })
            );
            const callback = vi.fn();
            await ftpService.getThumbnails({ dir: "media", names: ["first.PNG", "second.PNG"], authUser, callback });
            expect(callback).toHaveBeenCalledWith({ name: "first.PNG", thumbnail: null });
            expect(callback).toHaveBeenCalledWith({ name: "second.PNG", thumbnail });
            expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    message: "Thumbnail service returned an unexpected HTTP error",
                    context: expect.stringMatching(
                        /^User: user-id\nRequest: .*\nBatch: .*\nFile: media\/first.PNG\nHTTP status: 502$/
                    ),
                    error: expect.any(SyntaxError)
                })
            );
        });

        it("leaves logging of generator HTTP errors to the generator", async () => {
            vi.stubGlobal(
                "fetch",
                vi.fn(async (url: string) => {
                    if (url.endsWith("/batches")) {
                        return new Response(null, { status: 204 });
                    }

                    return Response.json({ code: "THUMBNAIL_GENERATION_FAILED" }, { status: 500 });
                })
            );
            const callback = vi.fn();
            await ftpService.getThumbnails({ dir: "media", names: ["photo.PNG"], authUser, callback });
            expect(callback).toHaveBeenCalledWith({ name: "photo.PNG", thumbnail: null });
            expect(logger.warn).not.toHaveBeenCalled();
            expect(logger.error).not.toHaveBeenCalled();
        });

        it("returns null when the generator response exceeds the allowed size", async () => {
            vi.stubGlobal(
                "fetch",
                vi.fn(() => Promise.resolve(new Response(Buffer.alloc(5 * 1024 * 1024 + 1))))
            );
            const callback = vi.fn();
            await ftpService.getThumbnails({ dir: "media", names: ["oversized.mp4"], authUser, callback });
            expect(callback).toHaveBeenCalledWith({ name: "oversized.mp4", thumbnail: null });
        });

        it("returns null when a thumbnail cannot be generated", async () => {
            mockClient.stat.mockRejectedValue(new Error("missing"));
            const callback = vi.fn();
            await ftpService.getThumbnails({ dir: "media", names: ["missing.mp4"], authUser, callback });
            expect(mockClient.stat).toHaveBeenCalledWith("media/missing.mp4");
            expect(callback).toHaveBeenCalledWith({ name: "missing.mp4", thumbnail: null });
        });
    });

    describe("makeDir", () => {
        beforeEach(() => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.mkdir.mockImplementation(async (remotePath) => `${remotePath} directory created`);
        });

        it("should create a directory", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            await expect(ftpService.makeDir({ dir: "files", name: "images", authUser })).resolves.toBeUndefined();
            expect(mockClient.list).toHaveBeenCalledWith("files");
            expect(mockClient.mkdir).toHaveBeenCalledWith("files/images");
            expect(execute).toHaveBeenCalledWith(expect.objectContaining({ pool: "interactive" }));
        });

        it("should generate a copy name when directory already exists", async () => {
            mockClient.list.mockResolvedValue([{ name: "images" }]);
            await expect(ftpService.makeDir({ dir: "files", name: "images", authUser })).resolves.toBeUndefined();
            expect(mockClient.mkdir).toHaveBeenCalledWith("files/images (1)");
        });

        it("should generate incremental copy names", async () => {
            mockClient.list.mockResolvedValue([{ name: "images" }, { name: "images (1)" }, { name: "images (2)" }]);
            await ftpService.makeDir({ dir: "files", name: "images", authUser });
            expect(mockClient.mkdir).toHaveBeenCalledWith("files/images (3)");
        });

        it("should retry when the candidate directory is created concurrently", async () => {
            mockClient.list.mockResolvedValueOnce([]).mockResolvedValueOnce([{ name: "images" }]);
            mockClient.mkdir.mockResolvedValueOnce("files/images already exists");
            await ftpService.makeDir({ dir: "files", name: "images", authUser });
            expect(mockClient.mkdir).toHaveBeenNthCalledWith(1, "files/images");
            expect(mockClient.mkdir).toHaveBeenNthCalledWith(2, "files/images (1)");
        });
    });

    describe("copy", () => {
        it.each([
            ["EDQUOT", "FTP_QUOTA_EXCEEDED", 507],
            ["ENOSPC", "FTP_STORAGE_FULL", 507]
        ] as const)(
            "cleans a partial copy after a confirmed storage failure (%s)",
            async (storageError, code, status) => {
                const cause = Object.assign(new Error("Failure"), { code: 4 });
                sftpMonitorService.consume.mockImplementation(async ({ userId, timestamp }) => {
                    return { type: "error", error: storageError, userId, timestamp };
                });
                mockClient.exists.mockResolvedValue(false);
                mockClient.put.mockResolvedValueOnce(undefined);
                mockClient.createReadStream.mockReturnValueOnce(Readable.from("contents"));
                mockClient.createWriteStream.mockReturnValueOnce(
                    new Writable({ write: (_chunk, _encoding, callback) => callback(cause) })
                );

                await expect(
                    ftpService.copy({
                        dir: "source",
                        destination: "target",
                        entries: [{ name: "file.txt", type: "FILE" }],
                        authUser
                    })
                ).rejects.toMatchObject({ code, status, cause });
                expect(mockClient.delete).toHaveBeenCalledExactlyOnceWith("target/file.txt");
            }
        );

        it("stops the copy streams when SFTP disconnects", async () => {
            mockClient.exists.mockResolvedValue(false);
            const source = new PassThrough();
            mockClient.createReadStream.mockReturnValue(source);
            const onFailure = vi.fn();
            const onApplied = vi.fn();
            const copying = ftpService.copy({
                dir: "source",
                destination: "target",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser,
                onStart: vi.fn(),
                onApplied,
                onFailure
            });
            const rejection = expect(copying).rejects.toThrow();
            await vi.waitFor(() => expect(mockClient.createWriteStream).toHaveBeenCalledOnce());
            const close = mockClient.on.mock.calls.filter(([event]) => event === "close").at(-1)?.[1];
            close();
            await rejection;

            expect(source.destroyed).toBe(true);
            expect(onApplied).not.toHaveBeenCalled();
            expect(onFailure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ connectionLost: true }));
        });

        it("uses the copy connection for the final directory listing", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.createReadStream.mockReturnValue(Readable.from("contents"));
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            await ftpService.copy({
                dir: "source",
                destination: "target",
                entries: [{ name: "file.txt", type: "FILE" }],
                recoveryTargets: [{ destinationPath: "target/file.txt", partial: false }],
                authUser,
                onComplete: async ({ list }) => {
                    await expect(list?.("target")).resolves.toEqual([]);
                }
            });

            expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pool: "transfer" }));
            expect(mockClient.list).toHaveBeenCalledExactlyOnceWith("target");
        });

        it("reports a disconnect during the final listing even after the copy was applied", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.createReadStream.mockReturnValue(Readable.from("contents"));
            const onApplied = vi.fn();
            const onFailure = vi.fn();
            const error = new Error("Connection closed");

            await expect(
                ftpService.copy({
                    dir: "source",
                    destination: "target",
                    entries: [{ name: "file.txt", type: "FILE" }],
                    authUser,
                    onApplied,
                    onFailure,
                    onComplete: async ({ onConnectionFailure }) => {
                        onConnectionFailure?.();
                        throw error;
                    }
                })
            ).rejects.toBe(error);

            expect(onApplied).toHaveBeenCalledExactlyOnceWith({ index: 0 });
            expect(onFailure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ connectionLost: true }));
        });

        it("replaces a partial copy at its saved destination under the existing copy flow", async () => {
            mockClient.exists.mockImplementation(async (remotePath) =>
                remotePath === "target/file (2).txt" ? "-" : false
            );
            mockClient.createReadStream.mockReturnValue(Readable.from("contents"));
            const onStart = vi.fn();
            const onApplied = vi.fn();
            await ftpService.copy({
                dir: "source",
                destination: "target",
                entries: [{ name: "file.txt", type: "FILE" }],
                recoveryTargets: [{ destinationPath: "target/file (2).txt", partial: true }],
                authUser,
                onStart,
                onApplied
            });
            expect(mockClient.delete).toHaveBeenCalledExactlyOnceWith("target/file (2).txt");
            expect(mockClient.createReadStream).toHaveBeenCalledExactlyOnceWith("source/file.txt");
            expect(mockClient.put).toHaveBeenCalledWith(expect.any(Buffer), "target/file (2).txt", expect.any(Object));
            expect(onStart.mock.invocationCallOrder[0]).toBeLessThan(mockClient.put.mock.invocationCallOrder[0]);
            expect(onApplied).toHaveBeenCalledExactlyOnceWith({ index: 0 });
        });

        it("copies without an entry callback", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.createReadStream.mockReturnValue(Readable.from([Buffer.from("data")]));
            await expect(
                ftpService.copy({
                    dir: "source",
                    destination: "target",
                    entries: [{ name: "file.txt", type: "FILE" }],
                    authUser
                })
            ).resolves.toBeUndefined();
            expect(mockClient.createReadStream).toHaveBeenCalledWith("source/file.txt");
        });

        it("copies directory contents and empty subdirectories", async () => {
            mockClient.mkdir.mockImplementation(async (remotePath) => `${remotePath} directory created`);
            mockClient.list.mockImplementation(async (remotePath) => {
                if (remotePath === "source/photos") {
                    return [
                        { name: "empty", type: "d" },
                        { name: "photo.jpg", type: "-" }
                    ];
                }

                return [];
            });
            mockClient.createReadStream.mockReturnValue(Readable.from([Buffer.from("photo")]));
            const onEntry = vi.fn();
            await ftpService.copy({
                dir: "source",
                destination: "target",
                entries: [{ name: "photos", type: "DIR" }],
                authUser,
                onEntry
            });
            expect(mockClient.mkdir).toHaveBeenCalledWith("target/photos", false);
            expect(mockClient.mkdir).toHaveBeenCalledWith("target/photos/empty", false);
            expect(mockClient.createReadStream).toHaveBeenCalledWith("source/photos/photo.jpg");
            expect(onEntry).toHaveBeenCalledWith({ name: "photos", type: "DIR" }, "photos");
            expect(mockClient.delete).not.toHaveBeenCalled();
        });

        it("copies a file within its directory without modifying the original", async () => {
            mockClient.list.mockResolvedValue([{ name: "file.txt" }]);
            mockClient.createReadStream.mockReturnValue(Readable.from([Buffer.from("data")]));
            const chunks: Buffer[] = [];
            mockClient.createWriteStream.mockReturnValue(
                new Writable({
                    write(chunk, _encoding, callback) {
                        chunks.push(Buffer.from(chunk));
                        callback();
                    }
                })
            );
            const onEntry = vi.fn();
            await ftpService.copy({
                dir: "files",
                destination: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser,
                onEntry
            });
            expect(mockClient.createReadStream).toHaveBeenCalledWith("files/file.txt");
            expect(Buffer.concat(chunks).toString()).toBe("data");
            expect(onEntry).toHaveBeenCalledWith({ name: "file.txt", type: "FILE" }, "file (1).txt");
            expect(mockClient.delete).not.toHaveBeenCalled();
        });

        it("checkpoints only copy items that started before a failure", async () => {
            const error = new Error("SFTP write failed");
            const checkpoint = vi.fn();
            mockClient.createReadStream.mockImplementation(() => {
                throw error;
            });

            await expect(
                ftpService.copy({
                    dir: "source",
                    destination: "target",
                    entries: [
                        { name: "first.txt", type: "FILE" },
                        { name: "second.txt", type: "FILE" }
                    ],
                    authUser,
                    onEntry: vi.fn(),
                    onFailure: async ({ forStartedItems }) => {
                        await forStartedItems(checkpoint);
                    }
                })
            ).rejects.toBe(error);
            expect(checkpoint).toHaveBeenCalledExactlyOnceWith({ index: 0 });
        });

        it("cleans copied roots recursively if a nested copy fails", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.mkdir.mockImplementation(async (remotePath) => `${remotePath} directory created`);
            mockClient.list.mockImplementation(async (remotePath) => {
                if (remotePath === "source/photos") {
                    return [
                        { name: "first.jpg", type: "-" },
                        { name: "second.jpg", type: "-" }
                    ];
                }
                return [];
            });
            mockClient.createReadStream.mockImplementation((remotePath) => {
                if (remotePath.endsWith("second.jpg")) {
                    return Readable.from(
                        (async function* () {
                            throw new Error("Read failed");
                        })()
                    );
                }
                return Readable.from([Buffer.from("data")]);
            });
            await expect(
                ftpService.copy({
                    dir: "source",
                    destination: "target",
                    entries: [
                        { name: "document.txt", type: "FILE" },
                        { name: "photos", type: "DIR" }
                    ],
                    authUser,
                    onEntry: vi.fn()
                })
            ).rejects.toMatchObject({ code: "FTP_COPY_FAILED" });
            expect(mockClient.delete).toHaveBeenCalledExactlyOnceWith("target/document.txt");
            expect(mockClient.rmdir).toHaveBeenCalledExactlyOnceWith("target/photos", true);
            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    event: "sftp.operation.failed",
                    context: "Error code: FTP_COPY_FAILED\nUser: user-id\nSource: source\nDestination: target"
                })
            );
        });
    });

    describe("move", () => {
        beforeEach(() => {
            sftpMonitorService.consume.mockImplementation(async (params) => ({ type: "error", ...params }));
        });

        it("rejects active and queued MOVE calls when their transfer connections close", async () => {
            const listing = Promise.withResolvers<[]>();
            const closing = Promise.withResolvers<void>();
            mockClient.list.mockImplementationOnce(() => listing.promise);
            mockCloseClient.mockImplementationOnce(() => closing.promise);
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            const onFailure = vi.fn();
            const move = (name: string) => {
                return ftpService.move({
                    authUser,
                    dir: "source",
                    destination: "target",
                    entries: [{ name, type: "FILE" }],
                    onPrepared: vi.fn(),
                    onEntry: vi.fn(),
                    onFailure
                });
            };

            vi.useFakeTimers();
            try {
                const first = expect(move("first.txt")).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED" });
                await vi.advanceTimersByTimeAsync(0);
                expect(mockClient.list).toHaveBeenCalledOnce();

                const second = expect(move("second.txt")).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED" });
                await vi.advanceTimersByTimeAsync(0);
                expect(execute).toHaveBeenCalledTimes(2);
                expect(execute).toHaveBeenCalledWith(expect.objectContaining({ pool: "transfer" }));
                const closeListeners = mockClient.on.mock.calls.filter(([event]) => event === "close");
                vi.mocked(FtpClient.getClient).mockRejectedValueOnce(new Error("Connection refused"));
                for (const [, close] of closeListeners) {
                    close();
                }
                await Promise.all([first, second]);
                expect(onFailure).toHaveBeenCalledTimes(2);
                expect(onFailure).toHaveBeenNthCalledWith(1, { connectionLost: true });
                expect(onFailure).toHaveBeenNthCalledWith(2, { connectionLost: true });
                expect(mockClient.rename).not.toHaveBeenCalled();
            } finally {
                listing.resolve([]);
                closing.resolve();
                vi.useRealTimers();
            }
        });

        it("leaves a recorded MOVE pending when the client was already disconnected", async () => {
            const failure = Object.assign(new Error("exists: No SFTP connection available"), {
                code: "ERR_NOT_CONNECTED"
            });
            mockClient.exists.mockRejectedValueOnce(failure);
            const onFailure = vi.fn();

            await expect(
                ftpService.move({
                    authUser,
                    dir: "source",
                    destination: "target",
                    entries: [{ name: "file.txt", type: "FILE" }],
                    onPrepared: async () => "operation-id",
                    onStart: vi.fn(),
                    onEntry: vi.fn(),
                    onFailure
                })
            ).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED", status: 503, cause: failure });

            expect(onFailure).toHaveBeenCalledExactlyOnceWith({ connectionLost: true });
            expect(mockClient.rename).not.toHaveBeenCalled();
        });

        it("reconciles a recorded rename when only the destination remains", async () => {
            mockClient.exists.mockImplementation(async (remotePath) => {
                return remotePath === "target/file.txt" ? "-" : false;
            });
            const onApplied = vi.fn();
            const onComplete = vi.fn();

            await ftpService.move({
                authUser,
                dir: "source",
                destination: "target",
                entries: [{ name: "file.txt", type: "FILE" }],
                operationId: "operation-id",
                recoveryTargets: [{ destinationPath: "target/file.txt", partial: true }],
                onEntry: vi.fn(),
                onApplied,
                onComplete
            });

            expect(mockClient.rename).not.toHaveBeenCalled();
            expect(onApplied).toHaveBeenCalledExactlyOnceWith({ index: 0 });
            expect(onComplete).toHaveBeenCalledOnce();
        });

        it("uses the move connection to list both directories after the rename", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            await ftpService.move({
                authUser,
                dir: "source",
                destination: "target",
                entries: [{ name: "file.txt", type: "FILE" }],
                recoveryTargets: [{ destinationPath: "target/file.txt", partial: false }],
                onEntry: vi.fn(),
                onComplete: async ({ list }) => {
                    await expect(list?.("source")).resolves.toEqual([]);
                    await expect(list?.("target")).resolves.toEqual([]);
                }
            });

            expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pool: "transfer" }));
            expect(mockClient.rename).toHaveBeenCalledExactlyOnceWith("source/file.txt", "target/file.txt");
            expect(mockClient.list.mock.calls).toEqual([["source"], ["target"]]);
        });

        it("keeps a completion database error distinct from an SFTP disconnection", async () => {
            const error = Object.assign(new Error("PostgreSQL connection reset"), { code: "ECONNRESET" });
            const onFailure = vi.fn();
            await expect(
                ftpService.move({
                    authUser,
                    dir: "source",
                    destination: "target",
                    entries: [{ name: "file.txt", type: "FILE" }],
                    operationId: "operation-id",
                    recoveryTargets: [{ destinationPath: "target/file.txt", partial: false }],
                    onEntry: vi.fn(),
                    onComplete: async () => {
                        throw error;
                    },
                    onFailure
                })
            ).rejects.toBe(error);

            expect(onFailure).toHaveBeenCalledExactlyOnceWith({
                connectionLost: false,
                reservationId: "operation-id"
            });
        });

        it("does not start a rollback rename if the interrupted rename left the origin in place", async () => {
            mockClient.exists.mockResolvedValue("-");
            const onRestoring = vi.fn();
            const onRestored = vi.fn();

            await ftpService.restoreMove({
                authUser,
                paths: [{ sourcePath: "source/file.txt", destinationPath: "target/file.txt", partial: true }],
                mode: "rename",
                onRestoring,
                onRestored,
                onConnectionFailure: vi.fn()
            });

            expect(onRestoring).not.toHaveBeenCalled();
            expect(mockClient.rename).not.toHaveBeenCalled();
            expect(onRestored).toHaveBeenCalledExactlyOnceWith({ index: 0 });
        });

        it("restores a persisted rename failure under the operation's own reservation", async () => {
            const error = new Error("Move failed");
            mockClient.exists.mockImplementation(async (remotePath) => {
                return remotePath === "target/first.txt" && mockClient.rename.mock.calls.length > 0 ? "-" : false;
            });
            mockClient.rename
                .mockResolvedValueOnce(undefined)
                .mockRejectedValueOnce(error)
                .mockResolvedValueOnce(undefined);
            sftpMonitorService.consume.mockResolvedValueOnce(undefined);
            const onRestored = vi.fn();

            await expect(
                ftpService.move({
                    authUser,
                    dir: "source",
                    destination: "target",
                    entries: [
                        { name: "first.txt", type: "FILE" },
                        { name: "second.txt", type: "FILE" }
                    ],
                    onPrepared: async () => "database-id",
                    onStart: vi.fn(),
                    onEntry: vi.fn(),
                    onFailure: async ({ reservationId }) => {
                        expect(reservationId).toBe("database-id");
                        await ftpService.restoreMove({
                            authUser,
                            operationId: reservationId,
                            paths: [{ sourcePath: "source/first.txt", destinationPath: "target/first.txt" }],
                            mode: "rename",
                            onRestoring: vi.fn(),
                            onRestored,
                            onConnectionFailure: vi.fn()
                        });
                    }
                })
            ).rejects.toBe(error);

            expect(mockClient.rename).toHaveBeenLastCalledWith("target/first.txt", "source/first.txt");
            expect(onRestored).toHaveBeenCalledOnce();
        });

        it("does not copy when the monitor has no matching EXDEV", async () => {
            const error = new Error("Rename failed");
            sftpMonitorService.consume.mockResolvedValueOnce(undefined);
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename.mockRejectedValueOnce(error);
            await expect(
                ftpService.move({
                    dir: "source",
                    destination: "target",
                    entries: [{ name: "file.txt", type: "FILE" }],
                    authUser,
                    onEntry: vi.fn()
                })
            ).rejects.toMatchObject({ code: "FTP_MOVE_FAILED", cause: error });
            expect(sftpMonitorService.consume).toHaveBeenCalledWith({
                userId: authUser.id,
                timestamp: expect.any(Number),
                error: "EXDEV",
                origin: "source/file.txt",
                destination: "target/file.txt"
            });
            expect(mockClient.createReadStream).not.toHaveBeenCalled();
            expect(mockClient.delete).not.toHaveBeenCalled();
        });

        it.each([
            [4, "ENOSPC", "FTP_STORAGE_FULL", 507],
            ["EDQUOT", undefined, "FTP_QUOTA_EXCEEDED", 507]
        ] as const)("reports a storage failure during rename (%s)", async (sftpCode, monitorError, code, status) => {
            const cause = Object.assign(new Error("Failure"), { code: sftpCode });
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename.mockRejectedValueOnce(cause);
            sftpMonitorService.consume.mockImplementationOnce(async ({ userId, timestamp }) => {
                return monitorError ? { type: "error", error: monitorError, userId, timestamp } : undefined;
            });

            await expect(
                ftpService.move({
                    dir: "source",
                    destination: "target",
                    entries: [{ name: "file.txt", type: "FILE" }],
                    authUser,
                    onEntry: vi.fn()
                })
            ).rejects.toMatchObject({ code, status, cause });
            if (monitorError) {
                expect(sftpMonitorService.consume).toHaveBeenCalledExactlyOnceWith({
                    userId: authUser.id,
                    timestamp: expect.any(Number),
                    error: "EXDEV",
                    origin: "source/file.txt",
                    destination: "target/file.txt",
                    includeStorage: true
                });
            } else {
                expect(sftpMonitorService.consume).not.toHaveBeenCalled();
            }
        });

        it("returns EXDEV when the monitor event arrives after the rename fails", async () => {
            const monitor = new DefaultSftpMonitorService();
            const service = new FtpService({ ftpConnectionManager, sftpMonitorService: monitor });
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename.mockImplementationOnce(async (origin, destination) => {
                setTimeout(() => {
                    monitor.receive({
                        message: JSON.stringify({
                            type: "error",
                            userId: authUser.id,
                            timestamp: Date.now(),
                            error: "EXDEV",
                            origin,
                            destination
                        })
                    });
                }, 10);
                throw new Error("Failure");
            });
            const pending = await service.move({
                dir: "source",
                destination: "target",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser,
                onEntry: vi.fn()
            });
            expect(pending).toEqual({ id: expect.any(String), entries: [{ name: "file.txt", type: "FILE" }] });
            expect(mockClient.createReadStream).not.toHaveBeenCalled();
            await service.finishMove({ id: pending!.id, authUser, rollback: false });
        });

        it("does not consult the monitor when checking a collision fails", async () => {
            const error = new Error("Connection lost");
            mockClient.exists.mockRejectedValueOnce(error);
            mockClient.rename.mockRejectedValueOnce(new Error("Rename failed"));
            await expect(
                ftpService.move({
                    dir: "source",
                    destination: "target",
                    entries: [{ name: "file.txt", type: "FILE" }],
                    authUser,
                    onEntry: vi.fn()
                })
            ).rejects.toMatchObject({ code: "FTP_MOVE_FAILED", cause: error });
            expect(sftpMonitorService.consume).not.toHaveBeenCalled();
            expect(mockClient.createReadStream).not.toHaveBeenCalled();
        });

        it("returns only EXDEV entries and keeps their paths reserved until the move finishes", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename
                .mockResolvedValueOnce(undefined)
                .mockRejectedValueOnce(new Error("Failure"))
                .mockResolvedValueOnce(undefined);
            const onEntry = vi.fn();
            const entries: FtpEntry[] = [
                { name: "first.txt", type: "FILE" },
                { name: "second.txt", type: "FILE" },
                { name: "third.txt", type: "FILE" }
            ];
            const pending = await ftpService.move({ dir: "source", destination: "target", entries, authUser, onEntry });
            expect(pending).toEqual({ id: expect.any(String), entries: [entries[1]] });
            expect(onEntry).toHaveBeenCalledTimes(2);
            let otherStarted = false;
            const waiting = ftpConnectionManager.execute({
                authUser,
                pool: "transfer",
                paths: ["source/second.txt"],
                callback: async () => {
                    otherStarted = true;
                }
            });
            await ftpConnectionManager.execute({
                authUser,
                operationId: pending!.id,
                pool: "transfer",
                paths: ["source/second.txt"],
                callback: async () => {}
            });
            expect(otherStarted).toBe(false);
            await ftpService.finishMove({ id: pending!.id, authUser, rollback: false });
            await waiting;
            expect(otherStarted).toBe(true);
        });

        it("shares the move reservation with copy and delete until completion", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename.mockRejectedValueOnce(new Error("Failure"));
            mockClient.createReadStream.mockReturnValue(Readable.from([Buffer.from("data")]));
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            const pending = await ftpService.move({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                onEntry: vi.fn()
            });
            let started = false;
            const competing = ftpConnectionManager.execute({
                authUser,
                pool: "interactive",
                paths: ["target/file.txt"],
                callback: async () => {
                    started = true;
                }
            });
            await ftpService.copy({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                operationId: pending!.id,
                onEntry: vi.fn()
            });
            await ftpService.delete({ dir: "source", entries, authUser, operationId: pending!.id, onEntry: vi.fn() });
            expect(started).toBe(false);
            expect(mockClient.delete).toHaveBeenCalledWith("source/file.txt");
            await ftpService.finishMove({ id: pending!.id, authUser, rollback: false });
            await competing;
            expect(started).toBe(true);
        });

        it("removes the copied destination when the source still exists after deletion fails", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename.mockRejectedValueOnce(new Error("Failure"));
            mockClient.createReadStream.mockReturnValue(Readable.from([Buffer.from("data")]));
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            const pending = await ftpService.move({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                onEntry: vi.fn()
            });
            await ftpService.copy({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                operationId: pending!.id,
                onEntry: vi.fn()
            });
            mockClient.delete.mockRejectedValueOnce(new Error("delete failed"));
            await expect(
                ftpService.delete({ dir: "source", entries, authUser, operationId: pending!.id, onEntry: vi.fn() })
            ).rejects.toMatchObject({ code: "FTP_DELETE_FAILED" });
            mockClient.exists.mockResolvedValue("-");
            await ftpService.finishMove({
                id: pending!.id,
                authUser,
                rollback: true,
                copied: [
                    { sourcePath: "source/file.txt", destinationPath: "target/file.txt", type: "FILE", copied: true }
                ]
            });
            expect(mockClient.delete).toHaveBeenCalledWith("target/file.txt");
            expect(mockClient.createReadStream).not.toHaveBeenCalledWith("target/file.txt");
        });

        it("restores atomic moves when the compound phase fails", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Failure"));
            const entries: FtpEntry[] = [
                { name: "first.txt", type: "FILE" },
                { name: "second.txt", type: "FILE" }
            ];
            const pending = await ftpService.move({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                onEntry: vi.fn()
            });
            await ftpService.finishMove({ id: pending!.id, authUser, rollback: true });
            expect(mockClient.rename).toHaveBeenCalledWith("target/first.txt", "source/first.txt");
        });

        it("restores copied entries when rollback follows a completed deletion", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename.mockRejectedValueOnce(new Error("Failure"));
            mockClient.createReadStream.mockImplementation(() => Readable.from([Buffer.from("data")]));
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            const pending = await ftpService.move({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                onEntry: vi.fn()
            });
            await ftpService.copy({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                operationId: pending!.id,
                onEntry: vi.fn()
            });
            await ftpService.delete({ dir: "source", entries, authUser, operationId: pending!.id, onEntry: vi.fn() });
            await ftpService.finishMove({
                id: pending!.id,
                authUser,
                rollback: true,
                copied: [
                    { sourcePath: "source/file.txt", destinationPath: "target/file.txt", type: "FILE", copied: true }
                ]
            });
            expect(mockClient.createReadStream).toHaveBeenCalledWith("target/file.txt");
            expect(mockClient.delete).toHaveBeenCalledWith("target/file.txt");
        });

        it("restores missing files after a partial directory deletion", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename.mockRejectedValueOnce(new Error("Failure"));
            mockClient.mkdir.mockImplementation(async (remotePath) => `${remotePath} directory created`);
            mockClient.list.mockImplementation(async (remotePath) => {
                return remotePath.endsWith("/photos")
                    ? [
                          { name: "first.jpg", type: "-" },
                          { name: "second.jpg", type: "-" }
                      ]
                    : [];
            });
            mockClient.createReadStream.mockImplementation(() => Readable.from([Buffer.from("data")]));
            const entries: FtpEntry[] = [{ name: "photos", type: "DIR" }];
            const pending = await ftpService.move({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                onEntry: vi.fn()
            });
            await ftpService.copy({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                operationId: pending!.id,
                onEntry: vi.fn()
            });
            mockClient.exists.mockImplementation(async (remotePath) => {
                if (remotePath === "source/photos") {
                    return "d";
                }

                if (remotePath === "source/photos/first.jpg") {
                    return "-";
                }

                return false;
            });
            mockClient.createReadStream.mockClear();
            await ftpService.finishMove({
                id: pending!.id,
                authUser,
                rollback: true,
                copied: [{ sourcePath: "source/photos", destinationPath: "target/photos", type: "DIR", copied: true }]
            });
            expect(mockClient.createReadStream).toHaveBeenCalledWith("target/photos/second.jpg");
            expect(mockClient.createReadStream).not.toHaveBeenCalledWith("target/photos/first.jpg");
            expect(mockClient.rmdir).toHaveBeenCalledWith("target/photos", true);
        });

        it("preserves the destination when restoring the source fails", async () => {
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename.mockRejectedValueOnce(new Error("Failure"));
            mockClient.createReadStream.mockImplementation(() => Readable.from([Buffer.from("data")]));
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            const pending = await ftpService.move({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                onEntry: vi.fn()
            });
            await ftpService.copy({
                dir: "source",
                destination: "target",
                entries,
                authUser,
                operationId: pending!.id,
                onEntry: vi.fn()
            });
            mockClient.createReadStream.mockImplementation(() =>
                Readable.from(
                    (async function* () {
                        throw new Error("restore failed");
                    })()
                )
            );
            await ftpService.finishMove({
                id: pending!.id,
                authUser,
                rollback: true,
                copied: [
                    { sourcePath: "source/file.txt", destinationPath: "target/file.txt", type: "FILE", copied: true }
                ]
            });
            expect(mockClient.delete).not.toHaveBeenCalledWith("target/file.txt");
            expect(logger.warn).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: "SFTP move rollback failed",
                    context: expect.stringContaining("Destination: target/file.txt")
                })
            );
        });

        it("does not attempt a rollback when the first move fails", async () => {
            const error = new Error("Move failed");
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename.mockRejectedValueOnce(error);
            sftpMonitorService.consume.mockResolvedValueOnce(undefined);
            await expect(
                ftpService.move({
                    dir: "source",
                    destination: "target",
                    entries: [{ name: "first.txt", type: "FILE" }],
                    authUser,
                    onEntry: vi.fn()
                })
            ).rejects.toMatchObject({ code: "FTP_MOVE_FAILED", cause: error });
            expect(mockClient.rename).toHaveBeenCalledOnce();
        });

        it("restores previously moved entries in reverse order when a later move fails", async () => {
            const error = new Error("Move failed");
            mockClient.exists.mockResolvedValue(false);
            mockClient.rename
                .mockResolvedValueOnce(undefined)
                .mockResolvedValueOnce(undefined)
                .mockRejectedValueOnce(error);
            sftpMonitorService.consume.mockResolvedValueOnce(undefined);
            const entries: FtpEntry[] = [
                { name: "first.txt", type: "FILE" },
                { name: "second.txt", type: "FILE" },
                { name: "third.txt", type: "FILE" }
            ];
            await expect(
                ftpService.move({ dir: "source", destination: "target", entries, authUser, onEntry: vi.fn() })
            ).rejects.toMatchObject({ code: "FTP_MOVE_FAILED", cause: error });
            expect(mockClient.rename).toHaveBeenNthCalledWith(4, "target/second.txt", "source/second.txt");
            expect(mockClient.rename).toHaveBeenNthCalledWith(5, "target/first.txt", "source/first.txt");
        });

        it("does not overwrite an occupied source and continues restoring the other entries", async () => {
            const error = new Error("Move failed");
            mockClient.rename
                .mockResolvedValueOnce(undefined)
                .mockResolvedValueOnce(undefined)
                .mockRejectedValueOnce(error);
            sftpMonitorService.consume.mockResolvedValueOnce(undefined);
            mockClient.exists.mockImplementation(async (remotePath) => {
                return remotePath === "source/second.txt" ? "-" : false;
            });
            const entries: FtpEntry[] = [
                { name: "first.txt", type: "FILE" },
                { name: "second.txt", type: "FILE" },
                { name: "third.txt", type: "FILE" }
            ];
            await expect(
                ftpService.move({ dir: "source", destination: "target", entries, authUser, onEntry: vi.fn() })
            ).rejects.toMatchObject({ code: "FTP_MOVE_FAILED", cause: error });
            expect(mockClient.rename).not.toHaveBeenCalledWith("target/second.txt", "source/second.txt");
            expect(mockClient.rename).toHaveBeenCalledWith("target/first.txt", "source/first.txt");
            expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ message: "SFTP move rollback failed" }));
        });

        it("restores the first entry when reporting its progress fails", async () => {
            const error = new Error("Progress failed");
            mockClient.exists.mockResolvedValue(false);
            await expect(
                ftpService.move({
                    dir: "source",
                    destination: "target",
                    entries: [{ name: "first.txt", type: "FILE" }],
                    authUser,
                    onEntry: vi.fn().mockRejectedValue(error)
                })
            ).rejects.toMatchObject({ code: "FTP_MOVE_FAILED", cause: error });
            expect(mockClient.rename).toHaveBeenCalledWith("target/first.txt", "source/first.txt");
        });

        it("should protect the destination path until completion processing finishes", async () => {
            let resume!: () => void;
            const pending = new Promise<void>((resolve) => {
                resume = resolve;
            });
            const onComplete = vi.fn(async () => pending);
            const moving = ftpService.move({
                dir: "source",
                destination: "files/sub",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser,
                onEntry: vi.fn(),
                onComplete
            });
            await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
            mockClient.rename.mockClear();
            const rename = ftpService.rename({
                dir: ".",
                entry: { name: "files", type: "DIR" },
                newName: "renamed",
                authUser
            });
            await ftpService.dir({ dir: "other", authUser });
            expect(mockClient.rename).not.toHaveBeenCalled();
            resume();
            await Promise.all([moving, rename]);
            expect(mockClient.rename).toHaveBeenCalledWith("files", "renamed");
        });

        it("should protect all moved entries and both parent paths until the move finishes", async () => {
            let resume!: () => void;
            const paused = new Promise<void>((resolve) => {
                resume = resolve;
            });
            const onEntry = vi.fn().mockImplementationOnce(() => paused);
            const moving = ftpService.move({
                dir: "files/source",
                destination: "backup/target",
                authUser,
                onEntry,
                entries: [
                    { name: "first.txt", type: "FILE" },
                    { name: "second.txt", type: "FILE" }
                ]
            });
            await vi.waitFor(() => expect(onEntry).toHaveBeenCalledTimes(1));
            const deletion = ftpService.delete({
                dir: "backup/target",
                entries: [{ name: "first.txt", type: "FILE" }],
                authUser,
                onEntry: vi.fn()
            });
            await ftpService.dir({ dir: "backup/other", authUser });
            expect(mockClient.delete).not.toHaveBeenCalled();
            resume();
            await Promise.all([moving, deletion]);
            expect(onEntry).toHaveBeenCalledTimes(2);
            expect(mockClient.delete).toHaveBeenCalledWith("backup/target/first.txt");
        });

        it("should move entries and avoid destination name collisions", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            mockClient.list.mockResolvedValue([{ name: "file.txt" }]);
            const entries: FtpEntry[] = [{ name: "file.txt", type: "FILE" }];
            const onEntry = vi.fn();
            await expect(
                ftpService.move({ dir: "files", destination: "backup", entries, authUser, onEntry })
            ).resolves.toBeUndefined();
            expect(mockClient.list).toHaveBeenCalledWith("backup");
            expect(mockClient.rename).toHaveBeenCalledWith("files/file.txt", "backup/file (1).txt");
            expect(onEntry).toHaveBeenCalledWith(entries[0], "file (1).txt");
            expect(execute).toHaveBeenCalledWith(expect.objectContaining({ pool: "transfer" }));
        });

        it("should move multiple entries using incremental collision names", async () => {
            mockClient.list.mockResolvedValue([{ name: "image.png" }]);
            const entries: FtpEntry[] = [
                { name: "image.png", type: "FILE" },
                { name: "image.png", type: "FILE" }
            ];
            const onEntry = vi.fn();
            await expect(
                ftpService.move({ dir: "files", destination: "backup", entries, authUser, onEntry })
            ).resolves.toBeUndefined();
            expect(onEntry).toHaveBeenNthCalledWith(1, entries[0], "image (1).png");
            expect(onEntry).toHaveBeenNthCalledWith(2, entries[1], "image (2).png");
        });
    });

    describe("rename", () => {
        it("should rename an entry", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            const entry: FtpEntry = { name: "file.txt", type: "FILE" };
            await expect(ftpService.rename({ dir: "files", entry, newName: "renamed.txt", authUser })).resolves.toEqual(
                { name: "renamed.txt", type: "FILE" }
            );
            expect(mockClient.list).toHaveBeenCalledWith("files");
            expect(mockClient.rename).toHaveBeenCalledWith("files/file.txt", "files/renamed.txt");
            expect(execute).toHaveBeenCalledWith(expect.objectContaining({ pool: "interactive" }));
        });

        it("records the original rename error without changing destination resolution", async () => {
            const error = new Error("Failure");
            mockClient.list.mockResolvedValueOnce([]).mockResolvedValueOnce([{ name: "renamed.txt" }]);
            mockClient.rename.mockReset().mockRejectedValueOnce(error).mockResolvedValue(undefined);
            mockClient.exists.mockResolvedValue("-");
            await expect(
                ftpService.rename({
                    dir: "files",
                    entry: { name: "file.txt", type: "FILE" },
                    newName: "renamed.txt",
                    authUser
                })
            ).resolves.toEqual({ name: "renamed (1).txt", type: "FILE" });
            expect(logger.warn).toHaveBeenCalledExactlyOnceWith({
                event: "sftp.operation.failed",
                message: "SFTP rename failed with an occupied destination",
                context: "Source: files/file.txt\nDestination: files/renamed.txt",
                error
            });
            expect(mockClient.rename).toHaveBeenCalledTimes(2);
        });

        it("should generate a copy name when new name already exists", async () => {
            mockClient.list.mockResolvedValue([{ name: "renamed.txt" }]);
            await ftpService.rename({
                dir: "files",
                entry: { name: "file.txt", type: "FILE" },
                newName: "renamed.txt",
                authUser
            });
            expect(mockClient.rename).toHaveBeenCalledWith("files/file.txt", "files/renamed (1).txt");
        });
    });

    describe("upload", () => {
        it("keeps an upload active beyond the timeout and grants a new idle period after its chunk", async () => {
            vi.useFakeTimers();
            try {
                mockClient.exists.mockResolvedValue(false);
                const started = Promise.withResolvers<void>();
                mockClient.createWriteStream.mockImplementationOnce(() => {
                    started.resolve();
                    return new Writable({ write: (_chunk, _encoding, callback) => callback() });
                });
                const session = await ftpService.createUpload({
                    dir: "files",
                    entries: [{ path: "file.txt", type: "FILE", size: 4 }],
                    authUser
                });
                const source = new PassThrough();
                const upload = ftpService.upload({
                    id: session.id,
                    entryPath: "file.txt",
                    authUser,
                    file: { originalname: "file.txt", mimetype: "application/octet-stream", stream: source }
                });
                await started.promise;
                await vi.advanceTimersByTimeAsync(30 * 60_000);
                expect(source.destroyed).toBe(false);
                source.end("da");
                await expect(upload).resolves.toEqual({ nextOffset: 2 });
                await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
                await expect(
                    ftpService.upload({
                        id: session.id,
                        entryPath: "file.txt",
                        offset: 2,
                        authUser,
                        file: {
                            originalname: "file.txt",
                            mimetype: "application/octet-stream",
                            stream: Readable.from("ta")
                        }
                    })
                ).resolves.toEqual({ nextOffset: 4 });
                await ftpService.completeUpload({ id: session.id, authUser });
                expect(logger.info).not.toHaveBeenCalledWith(
                    expect.objectContaining({ message: "SFTP transfer expired" })
                );
            } finally {
                vi.useRealTimers();
            }
        });

        it.each([
            ["EDQUOT", "FTP_QUOTA_EXCEEDED", 507],
            ["ENOSPC", "FTP_STORAGE_FULL", 507],
            [undefined, "FTP_UPLOAD_FAILED", 500]
        ] as const)(
            "classifies a failed upload from the matching monitor event (%s)",
            async (storageError, code, status) => {
                const cause = Object.assign(new Error("Failure"), { code: 4 });
                mockClient.put.mockResolvedValueOnce(undefined);
                sftpMonitorService.consume.mockImplementation(async ({ userId, timestamp }) => {
                    return storageError ? { type: "error", error: storageError, userId, timestamp } : undefined;
                });
                mockClient.createWriteStream.mockReturnValueOnce(
                    new Writable({ write: (_chunk, _encoding, callback) => callback(cause) })
                );
                const { id } = await ftpService.createUpload({
                    dir: "files",
                    entries: [{ path: "a.txt", type: "FILE" }],
                    authUser
                });

                await expect(
                    ftpService.upload({
                        id,
                        entryPath: "a.txt",
                        authUser,
                        file: {
                            originalname: "a.txt",
                            mimetype: "application/octet-stream",
                            stream: Readable.from("data")
                        }
                    })
                ).rejects.toMatchObject({
                    code,
                    status,
                    cause
                });
                expect(sftpMonitorService.consume).toHaveBeenCalledExactlyOnceWith({
                    userId: authUser.id,
                    timestamp: expect.any(Number),
                    error: "storage"
                });
                expect(logger.error).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({
                        event: "sftp.operation.failed",
                        context: `Error code: ${code}\nUser: ${authUser.id}\nuploadId: ${id}\nOperation: upload\nPath: a.txt`,
                        error: cause
                    })
                );
                await ftpService.rollbackUpload({ id, authUser });
                if (storageError) {
                    await expect(
                        ftpService.upload({
                            id,
                            entryPath: "a.txt",
                            authUser,
                            file: {
                                originalname: "a.txt",
                                mimetype: "application/octet-stream",
                                stream: Readable.from("retry")
                            }
                        })
                    ).rejects.toMatchObject({ code, status, cause });
                    expect(logger.error).toHaveBeenCalledOnce();
                }

                const [, uploadedPath] = mockClient.put.mock.calls[0];
                expect(mockClient.delete).toHaveBeenCalledWith(uploadedPath);
                expect(mockClient.delete).toHaveBeenCalledOnce();
            }
        );

        it.each([
            ["EDQUOT", "FTP_QUOTA_EXCEEDED", "SFTP storage quota exceeded"],
            ["ENOSPC", "FTP_STORAGE_FULL", "SFTP filesystem has insufficient storage"]
        ] as const)("does not hide a storage failure as a collision (%s)", async (storageError, code, message) => {
            const cause = Object.assign(new Error("Failure"), { code: 4 });
            const { id } = await ftpService.createUpload({
                dir: "files",
                entries: [{ path: "a.txt", type: "FILE" }],
                authUser
            });
            mockClient.put.mockReset().mockRejectedValueOnce(cause).mockResolvedValue(undefined);
            mockClient.exists.mockResolvedValue("-");
            sftpMonitorService.consume.mockImplementation(async ({ userId, timestamp }) => {
                return { type: "error", error: storageError, userId, timestamp };
            });
            await expect(
                ftpService.upload({
                    id,
                    entryPath: "a.txt",
                    authUser,
                    file: {
                        originalname: "a.txt",
                        mimetype: "application/octet-stream",
                        stream: Readable.from("data")
                    }
                })
            ).rejects.toMatchObject({ code, status: 507, cause });
            expect(mockClient.put).toHaveBeenCalledOnce();
            expect(mockClient.createWriteStream).not.toHaveBeenCalled();
            expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error: cause, message }));
            await ftpService.rollbackUpload({ id, authUser });
        });

        it("expires the retained quota error and does not expose it to another owner", async () => {
            vi.useFakeTimers();
            try {
                const cause = Object.assign(new Error("Failure"), { code: 4 });
                sftpMonitorService.consume.mockImplementation(async ({ userId, timestamp }) => {
                    return { type: "error", error: "EDQUOT", userId, timestamp };
                });
                mockClient.put.mockResolvedValueOnce(undefined);
                mockClient.createWriteStream.mockReturnValueOnce(
                    new Writable({ write: (_chunk, _encoding, callback) => callback(cause) })
                );
                const { id } = await ftpService.createUpload({
                    dir: "files",
                    entries: [{ path: "a.txt", type: "FILE" }],
                    authUser
                });
                await expect(
                    ftpService.upload({
                        id,
                        entryPath: "a.txt",
                        authUser,
                        file: {
                            originalname: "a.txt",
                            mimetype: "application/octet-stream",
                            stream: Readable.from("data")
                        }
                    })
                ).rejects.toMatchObject({ code: "FTP_QUOTA_EXCEEDED", status: 507 });
                await ftpService.rollbackUpload({ id, authUser });
                await expect(
                    ftpService.completeUpload({ id, authUser: { ...authUser, id: "another-user" } })
                ).rejects.toMatchObject({ code: "FTP_UPLOAD_FAILED", status: 404 });
                await expect(ftpService.completeUpload({ id, authUser })).rejects.toMatchObject({
                    code: "FTP_QUOTA_EXCEEDED",
                    status: 507
                });
                await vi.advanceTimersByTimeAsync(15 * 60_000);
                await expect(ftpService.completeUpload({ id, authUser })).rejects.toMatchObject({
                    code: "FTP_UPLOAD_FAILED",
                    status: 404
                });
                expect(logger.error).toHaveBeenCalledOnce();
            } finally {
                vi.useRealTimers();
            }
        });

        it("cleans uploaded files before a queued rename can take their parent lock", async () => {
            mockClient.list.mockReset().mockResolvedValue([]);
            mockClient.put.mockReset().mockResolvedValue(undefined);
            const { id } = await ftpService.createUpload({
                dir: "files",
                entries: [{ path: "a.txt", type: "FILE" }],
                authUser
            });
            await ftpService.upload({
                id,
                entryPath: "a.txt",
                authUser,
                file: { originalname: "a.txt", mimetype: "application/octet-stream", stream: Readable.from("data") }
            });
            const rename = ftpService.rename({
                dir: ".",
                entry: { name: "files", type: "DIR" },
                newName: "renamed",
                authUser
            });
            await ftpService.dir({ dir: ".", authUser });
            expect(mockClient.rename).not.toHaveBeenCalled();

            await expect(ftpService.rollbackUpload({ id, authUser })).resolves.toEqual({
                failed: false,
                connectionLost: false,
                durationMs: expect.any(Number),
                sizeBytes: 4
            });
            await rename;
            const [, uploadedPath] = mockClient.put.mock.calls[0];
            expect(mockClient.delete).toHaveBeenCalledWith(uploadedPath);
            expect(mockClient.delete.mock.invocationCallOrder[0]).toBeLessThan(
                mockClient.rename.mock.invocationCallOrder[0]
            );
        });

        it("allows directory listings while an interrupted upload is cleaned up", async () => {
            mockClient.list.mockReset().mockResolvedValue([]);
            mockClient.exists.mockReset().mockResolvedValue("d");
            mockClient.rmdir.mockReset();
            let finish = () => {};
            const removing = new Promise<void>((resolve) => {
                finish = resolve;
            });
            mockClient.rmdir.mockImplementationOnce(() => removing);
            const recovery = ftpService.delete({
                authUser,
                dir: "upload",
                entries: [{ name: "folder" }],
                recovery: true
            });
            await vi.waitFor(() => expect(mockClient.rmdir).toHaveBeenCalled());
            await expect(ftpService.dir({ dir: "upload/folder", authUser })).resolves.toEqual([]);
            finish();
            await recovery;
        });

        it("persists each root before writing and records cancellation after cleanup", async () => {
            mockClient.list.mockReset().mockResolvedValue([]);
            mockClient.put.mockReset().mockResolvedValue(undefined);
            const lifecycle = {
                start: vi.fn(),
                applied: vi.fn(),
                rollback: vi.fn(),
                restoring: vi.fn(),
                restored: vi.fn(),
                finish: vi.fn(),
                detach: vi.fn()
            };
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [{ path: "file.txt", type: "FILE" }],
                authUser,
                onPrepared: async () => lifecycle
            });
            await ftpService.upload({
                id: session.id,
                entryPath: "file.txt",
                authUser,
                file: { originalname: "file.txt", mimetype: "application/octet-stream", stream: Readable.from("data") }
            });
            expect(lifecycle.start).toHaveBeenCalledWith({ root: "file.txt", destination: expect.any(String) });
            expect(mockClient.put.mock.calls[0][1]).toBe(lifecycle.start.mock.calls[0][0].destination);
            expect(lifecycle.start.mock.invocationCallOrder[0]).toBeLessThan(
                mockClient.put.mock.invocationCallOrder[0]
            );
            expect(lifecycle.applied).toHaveBeenCalledWith({ root: "file.txt" });
            await ftpService.cancelTransfer({ id: session.id, authUser });
            expect(lifecycle.restoring).toHaveBeenCalledWith({ root: "file.txt" });
            expect(lifecycle.restored).toHaveBeenCalledWith({ root: "file.txt" });
        });

        it("leaves cleanup pending when the SFTP connection closes during an upload", async () => {
            const lifecycle = {
                start: vi.fn(),
                applied: vi.fn(),
                rollback: vi.fn(),
                restoring: vi.fn(),
                restored: vi.fn(),
                finish: vi.fn(),
                detach: vi.fn()
            };
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [{ path: "file.txt", type: "FILE" }],
                authUser,
                onPrepared: async () => lifecycle
            });
            const stream = new PassThrough();
            const destination = new PassThrough();
            mockClient.createWriteStream.mockReturnValueOnce(destination);
            const upload = ftpService.upload({
                id: session.id,
                entryPath: "file.txt",
                authUser,
                file: { originalname: "file.txt", mimetype: "application/octet-stream", stream }
            });
            await vi.waitFor(() => expect(mockClient.createWriteStream).toHaveBeenCalled());
            const close = mockClient.on.mock.calls.filter(([event]) => event === "close").at(-1)?.[1];
            expect(close).toBeDefined();
            close();
            await expect(upload).rejects.toMatchObject({
                code: "FTP_POOL_RESTORE_FAILED",
                status: 503,
                message: "Servidor desconectado"
            });
            await expect(ftpService.rollbackUpload({ id: session.id, authUser })).resolves.toEqual({
                failed: false,
                connectionLost: true,
                durationMs: expect.any(Number),
                sizeBytes: 0
            });
            expect(stream.destroyed).toBe(true);
            expect(destination.destroyed).toBe(true);
            expect(lifecycle.restored).not.toHaveBeenCalled();
        });

        it("should protect the directory until completion processing finishes", async () => {
            const session = await ftpService.createUpload({ dir: "files/sub", entries: [], authUser });
            let resume!: (value: string) => void;
            const pending = new Promise<string>((resolve) => {
                resume = resolve;
            });
            const onComplete = vi.fn(async () => pending);
            const completion = ftpService.completeUpload({ id: session.id, authUser, onComplete });
            await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
            const rename = ftpService.rename({
                dir: ".",
                entry: { name: "files", type: "DIR" },
                newName: "renamed",
                authUser
            });
            await ftpService.dir({ dir: "other", authUser });
            expect(mockClient.rename).not.toHaveBeenCalled();
            resume("done");
            await expect(completion).resolves.toBe("done");
            await rename;
            expect(mockClient.rename).toHaveBeenCalledWith("files", "renamed");
        });

        it("should release upload locks if completion processing fails", async () => {
            const session = await ftpService.createUpload({ dir: "files/sub", entries: [], authUser });
            await expect(
                ftpService.completeUpload({
                    id: session.id,
                    authUser,
                    onComplete: async () => {
                        throw new Error("list failed");
                    }
                })
            ).rejects.toThrow("list failed");
            await ftpService.rollbackUpload({ id: session.id, authUser });
            await ftpService.rename({
                dir: ".",
                entry: { name: "files", type: "DIR" },
                newName: "renamed",
                authUser
            });
            expect(mockClient.rename).toHaveBeenCalledWith("files", "renamed");
        });

        it("should protect an uploaded file between chunks until completion", async () => {
            mockClient.list.mockImplementation(async () => []);
            const session = await ftpService.createUpload({
                dir: "files",
                entries: [{ path: "photo.jpg", type: "FILE", size: 4 }],
                authUser
            });
            await ftpService.upload({
                id: session.id,
                entryPath: "photo.jpg",
                authUser,
                file: { originalname: "photo.jpg", mimetype: "application/octet-stream", stream: Readable.from("ab") }
            });
            expect(mockClient.put).toHaveBeenCalledWith(Buffer.alloc(0), "files/photo.jpg", expect.any(Object));
            const deletion = ftpService.delete({
                dir: "files",
                entries: [{ name: "photo.jpg", type: "FILE" }],
                authUser,
                onEntry: vi.fn()
            });
            await ftpService.dir({ dir: "other", authUser });
            expect(mockClient.delete).not.toHaveBeenCalled();
            await ftpService.upload({
                id: session.id,
                entryPath: "photo.jpg",
                offset: 2,
                authUser,
                file: { originalname: "photo.jpg", mimetype: "application/octet-stream", stream: Readable.from("cd") }
            });
            await ftpService.completeUpload({ id: session.id, authUser });
            await deletion;
            expect(mockClient.delete).toHaveBeenCalledWith("files/photo.jpg");
        });

        it("should protect all parent directories between upload chunks", async () => {
            const session = await ftpService.createUpload({
                dir: "fotos/fotitos",
                entries: [{ path: "photo.jpg", type: "FILE", size: 4 }],
                authUser
            });
            await ftpService.upload({
                id: session.id,
                entryPath: "photo.jpg",
                authUser,
                file: { originalname: "photo.jpg", mimetype: "application/octet-stream", stream: Readable.from("ab") }
            });
            const rename = ftpService.rename({
                dir: ".",
                entry: { name: "fotos", type: "DIR" },
                newName: "fotitos",
                authUser
            });
            await ftpService.dir({ dir: "fotos/other", authUser });
            expect(mockClient.rename).not.toHaveBeenCalled();
            await ftpService.upload({
                id: session.id,
                entryPath: "photo.jpg",
                offset: 2,
                authUser,
                file: { originalname: "photo.jpg", mimetype: "application/octet-stream", stream: Readable.from("cd") }
            });
            expect(mockClient.rename).not.toHaveBeenCalled();
            await ftpService.completeUpload({ id: session.id, authUser });
            await rename;
            expect(mockClient.rename).toHaveBeenCalledWith("fotos", "fotitos");
        });

        it("should create directories and upload each file independently", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            mockClient.list.mockResolvedValue([{ name: "images" }, { name: "images (1)" }]);
            const entries: FtpTransferEntry[] = [
                { path: "images", type: "DIR" },
                { path: "images/photo.jpg", type: "FILE" }
            ];
            const session = await ftpService.createUpload({
                dir: "upload/new",
                entries,
                authUser,
                onPrepared: async () => ({
                    operationId: "operation-id",
                    start: vi.fn(),
                    applied: vi.fn(),
                    restoring: vi.fn(),
                    restored: vi.fn()
                })
            });
            expect(session.entries).toEqual([
                { path: "images (2)", type: "DIR" },
                { path: "images (2)/photo.jpg", type: "FILE" }
            ]);
            expect(mockClient.mkdir).toHaveBeenCalledWith("upload/new", true);
            expect(mockClient.mkdir).toHaveBeenCalledWith("upload/new/images (2)", true);

            const file = {
                originalname: "photo.jpg",
                mimetype: "application/octet-stream",
                stream: Readable.from("photo")
            };
            await expect(
                ftpService.upload({
                    id: session.id,
                    entryPath: "images (2)/photo.jpg",
                    file,
                    authUser
                })
            ).resolves.toEqual({ nextOffset: 5 });
            expect(mockClient.put).toHaveBeenCalledWith(Buffer.alloc(0), "upload/new/images (2)/photo.jpg", {
                writeStreamOptions: { flags: "wx" }
            });
            expect(mockClient.createWriteStream).toHaveBeenCalledWith("upload/new/images (2)/photo.jpg", {
                flags: "r+",
                start: 0,
                highWaterMark: 50 * 1024 * 1024
            });
            await expect(ftpService.completeUpload({ id: session.id, authUser })).resolves.toEqual({
                dir: "upload/new"
            });
            expect(logger.info).toHaveBeenCalledWith(
                expect.objectContaining({
                    event: "sftp.operation.completed",
                    context: expect.stringMatching(
                        new RegExp(
                            `uploadId: ${session.id}\noperationId: operation-id\nOperation: upload\nSize: 5 bytes\nDuration: .* ms`
                        )
                    )
                })
            );
            expect(mockClient.rename).not.toHaveBeenCalled();
            expect(execute).toHaveBeenCalledWith(expect.objectContaining({ pool: "transfer" }));
        });

        it("finishes concurrent upload entries without capturing an early directory listing", async () => {
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [
                    { path: "photos/a.txt", type: "FILE" },
                    { path: "photos/b.txt", type: "FILE" }
                ],
                authUser
            });
            const a = new PassThrough();
            const b = new PassThrough();
            const upload = (name: string, stream: PassThrough) => {
                return ftpService.upload({
                    id: session.id,
                    entryPath: `photos/${name}`,
                    authUser,
                    file: { originalname: name, mimetype: "application/octet-stream", stream }
                });
            };

            mockClient.list.mockClear();
            const first = upload("a.txt", a);
            const second = upload("b.txt", b);
            await vi.waitFor(() => expect(mockClient.createWriteStream).toHaveBeenCalledTimes(2));
            a.end("a");
            await first;
            expect(mockClient.list).not.toHaveBeenCalledWith("upload");

            b.end("b");
            await second;
            expect(mockClient.list).not.toHaveBeenCalledWith("upload");

            const onComplete = vi.fn(async () => {});
            await ftpService.completeUpload({ id: session.id, authUser, onComplete });
            expect(onComplete).toHaveBeenCalledExactlyOnceWith({
                dir: "upload",
                onConnectionFailure: expect.any(Function)
            });
        });

        it("completes a directory-only upload", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            mockClient.list.mockResolvedValueOnce([]);
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [{ path: "empty", type: "DIR" }],
                authUser
            });
            const onComplete = vi.fn(async () => {});
            await ftpService.completeUpload({ id: session.id, authUser, onComplete });

            expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pool: "transfer" }));
            expect(onComplete).toHaveBeenCalledExactlyOnceWith({
                dir: "upload",
                onConnectionFailure: expect.any(Function)
            });
        });

        it("should reject completion while files are pending", async () => {
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [{ path: "file.txt", type: "FILE" }],
                authUser
            });
            await expect(ftpService.completeUpload({ id: session.id, authUser })).rejects.toThrow(
                "La subida contiene archivos pendientes"
            );
            await ftpService.cancelTransfer({ id: session.id, authUser });
        });

        it("should resolve collisions created while the upload is in progress", async () => {
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [{ path: "file.txt", type: "FILE" }],
                authUser
            });
            const file = {
                originalname: "file.txt",
                mimetype: "application/octet-stream",
                stream: Readable.from("content")
            };
            mockClient.list.mockResolvedValueOnce([{ name: "file.txt" }]);
            await ftpService.upload({ id: session.id, entryPath: "file.txt", file, authUser });
            await ftpService.completeUpload({ id: session.id, authUser });
            expect(mockClient.put).toHaveBeenCalledWith(Buffer.alloc(0), "upload/file (1).txt", {
                writeStreamOptions: { flags: "wx" }
            });
            expect(mockClient.createWriteStream).toHaveBeenCalledWith("upload/file (1).txt", {
                flags: "r+",
                start: 0,
                highWaterMark: 50 * 1024 * 1024
            });
            expect(mockClient.rename).not.toHaveBeenCalled();
        });

        it("should retry with the next available name when exclusive creation collides", async () => {
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [{ path: "file.txt", type: "FILE" }],
                authUser
            });
            mockClient.list.mockResolvedValueOnce([]).mockResolvedValueOnce([{ name: "file.txt" }]);
            mockClient.put.mockRejectedValueOnce(new Error("already exists"));
            mockClient.exists.mockResolvedValueOnce("-");
            await ftpService.upload({
                id: session.id,
                entryPath: "file.txt",
                file: {
                    originalname: "file.txt",
                    mimetype: "application/octet-stream",
                    stream: Readable.from("content")
                },
                authUser
            });
            expect(mockClient.put).toHaveBeenNthCalledWith(1, Buffer.alloc(0), "upload/file.txt", {
                writeStreamOptions: { flags: "wx" }
            });
            expect(mockClient.put).toHaveBeenNthCalledWith(2, Buffer.alloc(0), "upload/file (1).txt", {
                writeStreamOptions: { flags: "wx" }
            });
            expect(mockClient.createWriteStream).toHaveBeenCalledWith("upload/file (1).txt", {
                flags: "r+",
                start: 0,
                highWaterMark: 50 * 1024 * 1024
            });
            await ftpService.cancelTransfer({ id: session.id, authUser });
        });

        it("should upload a large file through sequential offsets", async () => {
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [{ path: "large.bin", type: "FILE", size: 11 }],
                authUser
            });
            await expect(
                ftpService.upload({
                    id: session.id,
                    entryPath: "large.bin",
                    offset: 0,
                    file: {
                        originalname: "large.bin",
                        mimetype: "application/octet-stream",
                        stream: Readable.from("hello")
                    },
                    authUser
                })
            ).resolves.toEqual({ nextOffset: 5 });
            await expect(ftpService.completeUpload({ id: session.id, authUser })).rejects.toThrow(
                "La subida contiene archivos pendientes"
            );
            await expect(
                ftpService.upload({
                    id: session.id,
                    entryPath: "large.bin",
                    offset: 5,
                    file: {
                        originalname: "large.bin",
                        mimetype: "application/octet-stream",
                        stream: Readable.from(" world")
                    },
                    authUser
                })
            ).resolves.toEqual({ nextOffset: 11 });
            const [remotePath] = mockClient.createWriteStream.mock.calls[0];
            expect(mockClient.createWriteStream).toHaveBeenNthCalledWith(2, remotePath, {
                flags: "r+",
                start: 5,
                highWaterMark: 50 * 1024 * 1024
            });
            await expect(ftpService.completeUpload({ id: session.id, authUser })).resolves.toEqual({ dir: "upload" });
        });

        it("should reject an unexpected upload offset without corrupting the session", async () => {
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [{ path: "large.bin", type: "FILE", size: 10 }],
                authUser
            });
            const file = {
                originalname: "large.bin",
                mimetype: "application/octet-stream",
                stream: Readable.from("chunk")
            };
            await expect(
                ftpService.upload({
                    id: session.id,
                    entryPath: "large.bin",
                    offset: 5,
                    file,
                    authUser
                })
            ).rejects.toThrow("Offset no válido, se esperaba 0");
            expect(mockClient.createWriteStream).not.toHaveBeenCalled();
            await ftpService.cancelTransfer({ id: session.id, authUser });
        });

        it("should identify session owners by user id", async () => {
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [{ path: "file.txt", type: "FILE" }],
                authUser
            });
            const otherUser = { id: "other-user-id", roles: authUser.roles };
            await expect(
                ftpService.upload({
                    id: session.id,
                    entryPath: "file.txt",
                    file: {
                        originalname: "file.txt",
                        mimetype: "application/octet-stream",
                        stream: Readable.from("content")
                    },
                    authUser: otherUser
                })
            ).rejects.toThrow("Sesión de transferencia no válida");
            await ftpService.cancelTransfer({ id: session.id, authUser });
        });

        it("should roll back every resource created by a cancelled upload", async () => {
            mockClient.exists.mockImplementation(async (remotePath) => (remotePath === "upload" ? "d" : false));
            const session = await ftpService.createUpload({
                dir: "upload/new",
                entries: [
                    { path: "images", type: "DIR" },
                    { path: "images/photo.jpg", type: "FILE" },
                    { path: "document.txt", type: "FILE" }
                ],
                authUser
            });
            const photo = {
                originalname: "photo.jpg",
                mimetype: "application/octet-stream",
                stream: Readable.from("photo")
            };
            const document = {
                originalname: "document.txt",
                mimetype: "application/octet-stream",
                stream: Readable.from("document")
            };
            mockClient.list.mockResolvedValue([]);
            await ftpService.upload({ id: session.id, entryPath: "images/photo.jpg", file: photo, authUser });
            await ftpService.upload({ id: session.id, entryPath: "document.txt", file: document, authUser });
            await ftpService.cancelTransfer({ id: session.id, authUser });
            expect(mockClient.delete).toHaveBeenCalledExactlyOnceWith("upload/new/document.txt");
            expect(mockClient.rmdir).toHaveBeenCalledWith("upload/new/images", true);
            expect(mockClient.rmdir).toHaveBeenCalledWith("upload/new", false);
            expect(mockClient.rmdir).not.toHaveBeenCalledWith("upload", false);
        });

        it("should roll back the whole upload when a file fails", async () => {
            const session = await ftpService.createUpload({
                dir: "upload",
                entries: [
                    { path: "first.txt", type: "FILE" },
                    { path: "second.txt", type: "FILE" }
                ],
                authUser
            });
            const first = {
                originalname: "first.txt",
                mimetype: "application/octet-stream",
                stream: Readable.from("first")
            };
            mockClient.list.mockResolvedValue([]);
            await ftpService.upload({ id: session.id, entryPath: "first.txt", file: first, authUser });
            mockClient.createWriteStream.mockImplementationOnce(
                () =>
                    new Writable({
                        write(chunk, encoding, callback) {
                            callback(new Error("connection lost"));
                        }
                    })
            );
            const second = {
                originalname: "second.txt",
                mimetype: "application/octet-stream",
                stream: Readable.from("second")
            };
            await expect(
                ftpService.upload({
                    id: session.id,
                    entryPath: "second.txt",
                    file: second,
                    authUser
                })
            ).rejects.toThrow("Error al subir los datos");
            await ftpService.rollbackUpload({ id: session.id, authUser });
            expect(mockClient.delete).toHaveBeenCalledWith("upload/first.txt");
            expect(mockClient.delete).toHaveBeenCalledWith("upload/second.txt");
            await expect(
                ftpService.upload({
                    id: session.id,
                    entryPath: "second.txt",
                    file: second,
                    authUser
                })
            ).rejects.toThrow("Sesión de transferencia no válida");
        });
    });

    describe("delete", () => {
        it("waits for the item checkpoint without deleting after the connection closes", async () => {
            const preparation = Promise.withResolvers<void>();
            const onStart = vi.fn(() => preparation.promise);
            const onApplied = vi.fn();
            const onConnectionFailure = vi.fn();
            const deleting = ftpService.delete({
                dir: "files",
                entries: [{ name: "pending.txt", type: "FILE" }],
                authUser,
                onStart,
                onApplied,
                onConnectionFailure,
                onEntry: vi.fn()
            });
            const rejection = expect(deleting).rejects.toThrow();
            await vi.waitFor(() => expect(onStart).toHaveBeenCalledOnce());
            const close = mockClient.on.mock.calls.findLast(([event]) => event === "close")?.[1];
            const settled = vi.fn();
            const settledDeletion = deleting.then(settled, settled);
            close();
            await vi.waitFor(() => expect(onConnectionFailure).toHaveBeenCalledOnce());
            expect(settled).not.toHaveBeenCalled();
            preparation.resolve();
            await rejection;
            await settledDeletion;
            expect(mockClient.delete).not.toHaveBeenCalled();
            expect(onApplied).not.toHaveBeenCalled();
        });

        it("treats an already absent entry as deleted during recovery", async () => {
            mockClient.exists.mockReset().mockResolvedValue(false);
            const onStart = vi.fn();
            const onApplied = vi.fn();
            const onEntry = vi.fn();
            await ftpService.delete({
                dir: "files",
                entries: [{ name: "missing.txt" }],
                authUser,
                recovery: true,
                onStart,
                onApplied,
                onEntry
            });
            expect(onStart).toHaveBeenCalledWith({ name: "missing.txt" });
            expect(onApplied).toHaveBeenCalledWith({ name: "missing.txt" });
            expect(onEntry).not.toHaveBeenCalled();
            expect(mockClient.delete).not.toHaveBeenCalled();
        });

        it("should protect the directory path until completion processing finishes", async () => {
            let resume!: () => void;
            const pending = new Promise<void>((resolve) => {
                resume = resolve;
            });
            const onComplete = vi.fn(async () => pending);
            const deleting = ftpService.delete({
                dir: "files/sub",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser,
                onEntry: vi.fn(),
                onComplete
            });
            await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce());
            const rename = ftpService.rename({
                dir: ".",
                entry: { name: "files", type: "DIR" },
                newName: "renamed",
                authUser
            });
            await ftpService.dir({ dir: "other", authUser });
            expect(mockClient.rename).not.toHaveBeenCalled();
            resume();
            await Promise.all([deleting, rename]);
            expect(mockClient.rename).toHaveBeenCalledWith("files", "renamed");
        });

        it("uses the deletion connection for the final directory listing", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            const onComplete: NonNullable<Parameters<typeof ftpService.delete>[0]["onComplete"]> = async ({ list }) => {
                await expect(list("files")).resolves.toEqual([]);
            };

            await ftpService.delete({
                dir: "files",
                entries: [{ name: "a.txt", type: "FILE" }],
                authUser,
                onComplete
            });

            expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pool: "transfer" }));
            expect(mockClient.list).toHaveBeenCalledExactlyOnceWith("files");
        });

        it("should delete files", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            const entries: FtpEntry[] = [{ name: "test.txt", type: "FILE" }];
            const onEntry = vi.fn();
            await expect(ftpService.delete({ dir: "files", entries, authUser, onEntry })).resolves.toBeUndefined();
            expect(mockClient.delete).toHaveBeenCalledWith("files/test.txt");
            expect(onEntry).toHaveBeenCalledWith(entries[0]);
            expect(execute).toHaveBeenCalledWith(expect.objectContaining({ pool: "transfer" }));
        });

        it("should delete directories", async () => {
            const entries: FtpEntry[] = [{ name: "images", type: "DIR" }];
            const onEntry = vi.fn();
            await expect(ftpService.delete({ dir: "files", entries, authUser, onEntry })).resolves.toBeUndefined();
            expect(mockClient.rmdir).toHaveBeenCalledWith("files/images", true);
            expect(onEntry).toHaveBeenCalledWith(entries[0]);
        });
    });

    describe("download", () => {
        it.each([false, true])("rejects a disconnected download with headersSent=%s", async (headersSent) => {
            mockClient.stat.mockResolvedValue({ size: 10 });
            const source = new PassThrough();
            const output = Object.assign(new PassThrough(), { headersSent });
            mockClient.createReadStream.mockReturnValueOnce(source);
            const { id } = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });

            const rejection = expect(
                ftpService.download({ id, entryPath: "file.txt", authUser, stream: output })
            ).rejects.toMatchObject({ code: "FTP_POOL_RESTORE_FAILED", status: 503 });
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalled());
            mockClient.on.mock.calls.findLast(([event]) => event === "close")?.[1]();
            await rejection;

            expect(source.destroyed).toBe(true);
            expect(output.destroyed).toBe(headersSent);
        });

        it("prepares files in nested directories using their remote paths", async () => {
            mockClient.list.mockImplementation(async (remotePath) => {
                if (remotePath === "files/docs") {
                    return [
                        { name: "sub", type: "d" },
                        { name: "first.txt", type: "-" }
                    ];
                }

                if (remotePath === "files/docs/sub") {
                    return [{ name: "second.txt", type: "-" }];
                }

                throw new Error(`Unexpected directory: ${remotePath}`);
            });
            mockClient.stat.mockImplementation(async (remotePath) => {
                if (remotePath === "files/docs/first.txt" || remotePath === "files/docs/sub/second.txt") {
                    return { size: 4 };
                }

                throw new Error(`Unexpected file: ${remotePath}`);
            });
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "docs", type: "DIR" }],
                authUser
            });
            expect(session).toMatchObject({
                totalBytes: 8,
                entries: [
                    { path: "docs", type: "DIR" },
                    { path: "docs/sub", type: "DIR" },
                    { path: "docs/sub/second.txt", type: "FILE", size: 4 },
                    { path: "docs/first.txt", type: "FILE", size: 4 }
                ]
            });
            await ftpService.cancelTransfer({ id: session.id, authUser });
        });
        it("starts two independent downloads concurrently when transfer capacity is available", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            const sources = [new PassThrough(), new PassThrough()];
            mockClient.createReadStream.mockReturnValueOnce(sources[0]).mockReturnValueOnce(sources[1]);
            const firstSession = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "first.txt", type: "FILE" }],
                authUser
            });
            const firstStream = new PassThrough();
            firstStream.resume();
            const first = ftpService.download({
                id: firstSession.id,
                entryPath: "first.txt",
                authUser,
                stream: firstStream
            });
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalledTimes(1));
            const secondSession = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "second.txt", type: "FILE" }],
                authUser
            });
            const secondStream = new PassThrough();
            secondStream.resume();
            const second = ftpService.download({
                id: secondSession.id,
                entryPath: "second.txt",
                authUser,
                stream: secondStream
            });
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalledTimes(2));
            sources.forEach((source) => source.end("data"));
            await Promise.all([first, second]);
            await Promise.all([
                ftpService.cancelTransfer({ id: firstSession.id, authUser }),
                ftpService.cancelTransfer({ id: secondSession.id, authUser })
            ]);
        });

        it("downloads the same file in two sessions and blocks deletion until both finish", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            const sources = [new PassThrough(), new PassThrough()];
            mockClient.createReadStream.mockReturnValueOnce(sources[0]).mockReturnValueOnce(sources[1]);
            const entries: FtpEntry[] = [{ name: "shared.txt", type: "FILE" }];
            const firstSession = await ftpService.createDownload({ dir: "files", entries, authUser });
            const firstStream = new PassThrough();
            firstStream.resume();
            const first = ftpService.download({
                id: firstSession.id,
                entryPath: "shared.txt",
                authUser,
                stream: firstStream
            });
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalledTimes(1));
            const secondSession = await ftpService.createDownload({ dir: "files", entries, authUser });
            const secondStream = new PassThrough();
            secondStream.resume();
            const second = ftpService.download({
                id: secondSession.id,
                entryPath: "shared.txt",
                authUser,
                stream: secondStream
            });
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalledTimes(2));
            const deletion = ftpService.delete({ dir: "files", entries, authUser, onEntry: vi.fn() });
            sources[0].end("data");
            await first;
            expect(mockClient.delete).not.toHaveBeenCalled();
            sources[1].end("data");
            await second;
            await deletion;
            expect(mockClient.delete).toHaveBeenCalledWith("files/shared.txt");
            await Promise.all([
                ftpService.cancelTransfer({ id: firstSession.id, authUser }),
                ftpService.cancelTransfer({ id: secondSession.id, authUser })
            ]);
        });

        it("allows two downloads of the same directory while protecting its contents", async () => {
            mockClient.list.mockResolvedValue([{ name: "shared.txt", type: "-" }]);
            mockClient.stat.mockResolvedValue({ size: 4 });
            const sources = [new PassThrough(), new PassThrough()];
            mockClient.createReadStream.mockReturnValueOnce(sources[0]).mockReturnValueOnce(sources[1]);
            const entries: FtpEntry[] = [{ name: "docs", type: "DIR" }];
            const firstSession = await ftpService.createDownload({ dir: "files", entries, authUser });
            const firstStream = new PassThrough();
            firstStream.resume();
            const first = ftpService.download({
                id: firstSession.id,
                entryPath: "docs/shared.txt",
                authUser,
                stream: firstStream
            });
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalledTimes(1));
            const secondSession = await ftpService.createDownload({ dir: "files", entries, authUser });
            const secondStream = new PassThrough();
            secondStream.resume();
            const second = ftpService.download({
                id: secondSession.id,
                entryPath: "docs/shared.txt",
                authUser,
                stream: secondStream
            });
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalledTimes(2));
            await expect(ftpService.dir({ dir: "files/docs", authUser, watcher: true })).resolves.toBeDefined();
            const deletion = ftpService.delete({
                dir: "files/docs",
                entries: [{ name: "shared.txt", type: "FILE" }],
                authUser,
                onEntry: vi.fn()
            });
            sources[0].end("data");
            await first;
            expect(mockClient.delete).not.toHaveBeenCalled();
            sources[1].end("data");
            await second;
            await deletion;
            expect(mockClient.delete).toHaveBeenCalledWith("files/docs/shared.txt");
            await Promise.all([
                ftpService.cancelTransfer({ id: firstSession.id, authUser }),
                ftpService.cancelTransfer({ id: secondSession.id, authUser })
            ]);
        });

        it("should release directory locks when the manifest contains no files", async () => {
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "empty", type: "DIR" }],
                authUser
            });
            await ftpService.delete({
                dir: "files",
                entries: [{ name: "empty", type: "DIR" }],
                authUser,
                onEntry: vi.fn()
            });
            expect(mockClient.rmdir).toHaveBeenCalledWith("files/empty", true);
            await ftpService.cancelTransfer({ id: session.id, authUser });
        });

        it("should release entries after completing a resumed download", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            mockClient.createReadStream.mockImplementation(() => Readable.from("cd"));
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });
            const stream = new PassThrough();
            stream.resume();
            await ftpService.download({ id: session.id, entryPath: "file.txt", offset: 2, authUser, stream });
            await ftpService.delete({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser,
                onEntry: vi.fn()
            });
            expect(mockClient.delete).toHaveBeenCalledWith("files/file.txt");
            await ftpService.cancelTransfer({ id: session.id, authUser });
        });

        it("should release all entries after the last file has been downloaded", async () => {
            mockClient.stat.mockResolvedValue({ size: 1 });
            mockClient.createReadStream.mockImplementation(() => Readable.from("x"));
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [
                    { name: "first", type: "FILE" },
                    { name: "second", type: "FILE" }
                ],
                authUser
            });
            const first = new PassThrough();
            first.resume();
            await ftpService.download({ id: session.id, entryPath: "first", authUser, stream: first });
            const deletion = ftpService.delete({
                dir: "files",
                entries: [{ name: "first", type: "FILE" }],
                authUser,
                onEntry: vi.fn()
            });
            await ftpService.dir({ dir: "other", authUser });
            expect(mockClient.delete).not.toHaveBeenCalled();
            const second = new PassThrough();
            second.resume();
            await ftpService.download({ id: session.id, entryPath: "second", authUser, stream: second });
            await deletion;
            expect(mockClient.delete).toHaveBeenCalledWith("files/first");
            await ftpService.cancelTransfer({ id: session.id, authUser });
        });

        it("should protect a downloaded directory until the session is closed", async () => {
            mockClient.list.mockResolvedValue([{ name: "nested.txt", type: "-" }]);
            mockClient.stat.mockResolvedValue({ size: 1 });
            const session = await ftpService.createDownload({
                dir: "files/sub",
                entries: [{ name: "docs", type: "DIR" }],
                authUser
            });
            const onEntry = vi.fn();
            const deletion = ftpService.delete({
                dir: "files/sub/docs",
                entries: [{ name: "nested.txt", type: "FILE" }],
                authUser,
                onEntry
            });
            const parentDeletion = ftpService.delete({
                dir: ".",
                entries: [{ name: "files", type: "DIR" }],
                authUser,
                onEntry
            });
            await ftpService.dir({ dir: "files/sub/other", authUser });
            expect(mockClient.delete).not.toHaveBeenCalled();
            expect(mockClient.rmdir).not.toHaveBeenCalled();
            await ftpService.cancelTransfer({ id: session.id, authUser });
            await Promise.all([deletion, parentDeletion]);
            expect(mockClient.delete).toHaveBeenCalledWith("files/sub/docs/nested.txt");
            expect(mockClient.rmdir).toHaveBeenCalledWith("./files", true);
        });

        it("should create a sized manifest and download from an offset", async () => {
            const execute = vi.spyOn(ftpConnectionManager, "execute");
            mockClient.list.mockImplementation(async (remotePath) =>
                remotePath === "files/docs" ? [{ name: "nested.txt", type: "-" }] : []
            );
            mockClient.stat.mockImplementation(async (remotePath) => ({
                size: remotePath === "files/file1.txt" ? 5 : 6
            }));
            mockClient.createReadStream.mockImplementation((remotePath, { start }) =>
                Readable.from(Buffer.from("nested").subarray(start))
            );
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [
                    { name: "file1.txt", type: "FILE" },
                    { name: "docs", type: "DIR" }
                ],
                authUser
            });
            expect(session).toEqual({
                id: expect.any(String),
                totalBytes: 11,
                entries: [
                    { path: "file1.txt", type: "FILE", size: 5 },
                    { path: "docs", type: "DIR" },
                    { path: "docs/nested.txt", type: "FILE", size: 6 }
                ]
            });
            const stream = new PassThrough() as PassThrough & { setHeader: (name: string, value: number) => void };
            stream.setHeader = vi.fn();
            const chunks: Buffer[] = [];
            stream.on("data", (chunk) => chunks.push(chunk));
            await ftpService.download({ id: session.id, entryPath: "docs/nested.txt", offset: 2, authUser, stream });
            expect(mockClient.createReadStream).toHaveBeenCalledWith("files/docs/nested.txt", {
                start: 2,
                end: 5,
                highWaterMark: 10 * 1024 * 1024
            });
            expect(stream.setHeader).toHaveBeenCalledWith("Content-Length", 4);
            expect(Buffer.concat(chunks).toString()).toBe("sted");
            await ftpService.cancelTransfer({ id: session.id, authUser });
            expect(execute).toHaveBeenCalledWith(expect.objectContaining({ pool: "transfer", readOnly: true }));
        });

        it("records one completed download only after every file finishes", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            mockClient.createReadStream.mockImplementation(() => Readable.from(Buffer.from("data")));
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [
                    { name: "first.txt", type: "FILE" },
                    { name: "second.txt", type: "FILE" }
                ],
                authUser
            });
            const stream = () =>
                new Writable({
                    write(_chunk, _encoding, callback) {
                        callback();
                    }
                });
            await ftpService.download({ id: session.id, entryPath: "first.txt", authUser, stream: stream() });
            expect(logger.info).not.toHaveBeenCalledWith(
                expect.objectContaining({ message: "SFTP transfer completed" })
            );
            await ftpService.download({ id: session.id, entryPath: "second.txt", authUser, stream: stream() });
            await ftpService.download({ id: session.id, entryPath: "second.txt", authUser, stream: stream() });
            await ftpService.cancelTransfer({ id: session.id, authUser });
            expect(
                logger.info.mock.calls.filter(([event]) => event.message === "SFTP transfer completed")
            ).toHaveLength(1);
            expect(logger.info).toHaveBeenCalledWith(
                expect.objectContaining({
                    event: "sftp.operation.completed",
                    context: expect.stringMatching(
                        new RegExp(`downloadId: ${session.id}\nOperation: download\nSize: 8 bytes\nDuration: .* ms`)
                    )
                })
            );
            expect(logger.info).not.toHaveBeenCalledWith(
                expect.objectContaining({ event: "sftp.operation.cancelled" })
            );
        });

        it.each([0, 2])("completes the HTTP download without waiting for remote EOF with offset %i", async (offset) => {
            const content = Buffer.from("data");
            mockClient.stat.mockResolvedValue({ size: content.length });
            let source: PassThrough | undefined;
            mockClient.createReadStream.mockImplementation(
                (_path: string, { start, end }: { start: number; end?: number }) => {
                    source = new PassThrough();
                    source.write(content.subarray(start));
                    if (end !== undefined) {
                        source.end();
                    }

                    return source;
                }
            );
            const { id } = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });
            const served = Promise.withResolvers<void>();
            const settled = served.promise.catch((error: unknown) => error);
            const server = createServer((_request, response) => {
                void ftpService
                    .download({ id, entryPath: "file.txt", offset, authUser, stream: response })
                    .then(served.resolve, served.reject);
            });
            await new Promise<void>((resolve, reject) => {
                server.once("error", reject);
                server.listen(0, "127.0.0.1", resolve);
            });
            try {
                const address = server.address();
                if (!address || typeof address === "string") {
                    throw new Error("HTTP download test server has no port");
                }

                const response = await fetch(`http://127.0.0.1:${address.port}/file`);
                expect(await response.text()).toBe(content.subarray(offset).toString());
                await ftpService.cancelTransfer({ id, authUser });
                await expect(settled).resolves.toBeUndefined();
                expect(logger.info).toHaveBeenCalledWith(
                    expect.objectContaining({ event: "sftp.operation.completed" })
                );
                expect(logger.info).not.toHaveBeenCalledWith(
                    expect.objectContaining({ event: "sftp.operation.cancelled" })
                );
            } finally {
                source?.destroy();
                server.closeAllConnections();
                await new Promise<void>((resolve, reject) => {
                    server.close((error) => {
                        if (error) {
                            reject(error);
                            return;
                        }

                        resolve();
                    });
                });
            }
        });

        it("records completion when the client closes the session as the last response finishes", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            mockClient.createReadStream.mockImplementation(() => Readable.from("data"));
            const { id } = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });
            const stream = new Writable({
                write(_chunk, _encoding, callback) {
                    callback();
                }
            });
            const closed = Promise.withResolvers<void>();
            stream.once("finish", () => {
                void ftpService.cancelTransfer({ id, authUser }).then(closed.resolve, closed.reject);
            });

            await Promise.all([ftpService.download({ id, entryPath: "file.txt", authUser, stream }), closed.promise]);

            expect(logger.info).toHaveBeenCalledWith(
                expect.objectContaining({
                    event: "sftp.operation.completed",
                    context: expect.stringMatching(
                        new RegExp(`downloadId: ${id}\nOperation: download\nSize: 4 bytes\nDuration: .* ms`)
                    )
                })
            );
            expect(logger.info).not.toHaveBeenCalledWith(
                expect.objectContaining({ event: "sftp.operation.cancelled" })
            );
        });

        it("should include empty files without adding directory sizes", async () => {
            mockClient.list.mockResolvedValue([{ name: "empty.txt", type: "-" }]);
            mockClient.stat.mockResolvedValue({ size: 0 });
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "docs", type: "DIR" }],
                authUser
            });
            expect(session).toEqual({
                id: expect.any(String),
                totalBytes: 0,
                entries: [
                    { path: "docs", type: "DIR" },
                    { path: "docs/empty.txt", type: "FILE", size: 0 }
                ]
            });
            const stream = new PassThrough() as PassThrough & { setHeader: (name: string, value: number) => void };
            stream.setHeader = vi.fn();
            await ftpService.download({ id: session.id, entryPath: "docs/empty.txt", authUser, stream });
            expect(stream.setHeader).toHaveBeenCalledWith("Content-Length", 0);
            expect(stream.writableEnded).toBe(true);
            await ftpService.cancelTransfer({ id: session.id, authUser });
        });

        it("should reject a stale download manifest", async () => {
            mockClient.stat.mockResolvedValueOnce({ size: 4 }).mockResolvedValueOnce({ size: 5 });
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });
            await expect(
                ftpService.download({
                    id: session.id,
                    entryPath: "file.txt",
                    authUser,
                    stream: new PassThrough()
                })
            ).rejects.toMatchObject({ code: "FTP_DOWNLOAD_STALE", status: 409 });
        });

        it("should reject a download when a manifest file was deleted", async () => {
            mockClient.stat.mockResolvedValueOnce({ size: 4 }).mockRejectedValueOnce(new Error("not found"));
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });
            await expect(
                ftpService.download({
                    id: session.id,
                    entryPath: "file.txt",
                    authUser,
                    stream: new PassThrough()
                })
            ).rejects.toMatchObject({ code: "FTP_DOWNLOAD_STALE", status: 409 });
        });

        it("should invalidate the whole session when a download fails", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            mockClient.createReadStream.mockReturnValue(
                Readable.from(
                    (async function* () {
                        throw new Error("connection lost");
                    })()
                )
            );
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });
            await expect(
                ftpService.download({
                    id: session.id,
                    entryPath: "file.txt",
                    authUser,
                    stream: new PassThrough()
                })
            ).rejects.toMatchObject({ code: "FTP_DOWNLOAD_FAILED" });
            await expect(
                ftpService.download({
                    id: session.id,
                    entryPath: "file.txt",
                    authUser,
                    stream: new PassThrough()
                })
            ).rejects.toThrow("Sesión de transferencia no válida");
        });

        it("should stop an active download when its session is cancelled", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            const source = new PassThrough();
            mockClient.createReadStream.mockReturnValue(source);
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });
            const download = ftpService.download({
                id: session.id,
                entryPath: "file.txt",
                authUser,
                stream: new PassThrough()
            });
            const settled = download.then(
                () => null,
                (error) => error
            );
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalledOnce());
            await ftpService.cancelTransfer({ id: session.id, authUser });
            expect(source.destroyed).toBe(true);
            await expect(settled).resolves.toMatchObject({ message: "Error al descargar" });
            expect(logger.error).not.toHaveBeenCalledWith(expect.objectContaining({ event: "sftp.operation.failed" }));
            expect(logger.info).not.toHaveBeenCalledWith(
                expect.objectContaining({ message: "SFTP transfer completed" })
            );
            expect(logger.info).toHaveBeenCalledWith(
                expect.objectContaining({
                    event: "sftp.operation.cancelled",
                    context: expect.stringMatching(/Operation: download\nTotal size: 4 bytes\nDuration: .+ ms/)
                })
            );
        });

        it("cancels a download while the HTTP response is still finishing", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            const source = new PassThrough();
            mockClient.createReadStream.mockReturnValue(source);
            const finishing = Promise.withResolvers<void>();
            const stream = new Writable({
                write(_chunk, _encoding, callback) {
                    callback();
                },
                final() {
                    finishing.resolve();
                }
            });
            const { id } = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });
            const rejected = expect(
                ftpService.download({ id, entryPath: "file.txt", authUser, stream })
            ).rejects.toThrow("Error al descargar");
            source.end("abcd");
            await finishing.promise;
            await ftpService.cancelTransfer({ id, authUser });

            await rejected;
            expect(stream.destroyed).toBe(true);
            expect(logger.error).not.toHaveBeenCalledWith(expect.objectContaining({ event: "sftp.operation.failed" }));
        });

        it("does not log a client-closed download as a server failure", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            mockClient.createReadStream.mockReturnValue(new PassThrough());
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });
            const stream = new PassThrough();
            const download = ftpService.download({ id: session.id, entryPath: "file.txt", authUser, stream });
            const rejected = expect(download).rejects.toThrow("Error al descargar");
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalledOnce());
            stream.destroy();
            await rejected;
            expect(logger.error).not.toHaveBeenCalledWith(expect.objectContaining({ event: "sftp.operation.failed" }));
        });

        it("records the original SFTP error when a download source fails", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            const source = new PassThrough();
            const error = new Error("SFTP source failed");
            mockClient.createReadStream.mockReturnValue(source);
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser
            });
            const download = ftpService.download({
                id: session.id,
                entryPath: "file.txt",
                authUser,
                stream: new PassThrough()
            });
            const rejected = expect(download).rejects.toThrow("Error al descargar");
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalledOnce());
            source.destroy(error);
            await rejected;
            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({ event: "sftp.operation.failed", error })
            );
        });

        it("keeps a download active beyond the session timeout and expires only after inactivity", async () => {
            vi.useFakeTimers();
            try {
                mockClient.stat.mockResolvedValue({ size: 4 });
                const source = new PassThrough();
                const started = Promise.withResolvers<void>();
                mockClient.createReadStream.mockImplementationOnce(() => {
                    started.resolve();
                    return source;
                });
                const session = await ftpService.createDownload({
                    dir: "files",
                    entries: [
                        { name: "first.txt", type: "FILE" },
                        { name: "second.txt", type: "FILE" }
                    ],
                    authUser
                });
                const stream = new PassThrough();
                stream.resume();
                const download = ftpService.download({ id: session.id, entryPath: "first.txt", authUser, stream });
                await started.promise;
                await vi.advanceTimersByTimeAsync(30 * 60_000);
                expect(source.destroyed).toBe(false);
                expect(stream.destroyed).toBe(false);
                expect(logger.info).not.toHaveBeenCalledWith(
                    expect.objectContaining({ message: "SFTP transfer expired" })
                );
                source.end("data");
                await download;
                await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
                expect(logger.info).not.toHaveBeenCalledWith(
                    expect.objectContaining({ message: "SFTP transfer expired" })
                );
                await vi.advanceTimersByTimeAsync(1);
                expect(logger.info).toHaveBeenCalledWith(
                    expect.objectContaining({
                        event: "sftp.operation.cancelled",
                        message: "SFTP transfer expired",
                        context: expect.stringMatching(
                            new RegExp(
                                `downloadId: ${session.id}\\nOperation: download\\nTotal size: 8 bytes\\nDuration: .* ms`
                            )
                        )
                    })
                );
                await expect(
                    ftpService.download({
                        id: session.id,
                        entryPath: "second.txt",
                        authUser,
                        stream: new PassThrough()
                    })
                ).rejects.toMatchObject({ code: "FTP_DOWNLOAD_FAILED" });
                expect(logger.error).not.toHaveBeenCalledWith(
                    expect.objectContaining({ event: "sftp.operation.failed" })
                );
            } finally {
                vi.useRealTimers();
            }
        });

        it("logs one cancellation when closing a download interrupts other active files", async () => {
            mockClient.stat.mockResolvedValue({ size: 4 });
            mockClient.createReadStream.mockImplementation(() => new PassThrough());
            const session = await ftpService.createDownload({
                dir: "files",
                entries: [
                    { name: "first.txt", type: "FILE" },
                    { name: "second.txt", type: "FILE" }
                ],
                authUser
            });
            const firstStream = new PassThrough();
            const first = ftpService.download({
                id: session.id,
                entryPath: "first.txt",
                authUser,
                stream: firstStream
            });
            const second = ftpService.download({
                id: session.id,
                entryPath: "second.txt",
                authUser,
                stream: new PassThrough()
            });
            const settled = Promise.allSettled([first, second]);
            await vi.waitFor(() => expect(mockClient.createReadStream).toHaveBeenCalledTimes(2));
            firstStream.destroy();
            await settled;
            expect(logger.info.mock.calls.filter(([event]) => event.event === "sftp.operation.cancelled")).toHaveLength(
                1
            );
            expect(logger.error).not.toHaveBeenCalledWith(expect.objectContaining({ event: "sftp.operation.failed" }));
        });

        it("should reject unsafe download totals", async () => {
            mockClient.stat.mockResolvedValue({ size: Number.MAX_SAFE_INTEGER });
            await expect(
                ftpService.createDownload({
                    dir: "files",
                    entries: [
                        { name: "first.bin", type: "FILE" },
                        { name: "second.bin", type: "FILE" }
                    ],
                    authUser
                })
            ).rejects.toThrow("Error al preparar la descarga");
        });
    });
});
