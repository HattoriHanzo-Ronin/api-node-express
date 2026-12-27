import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import createApp from "../../src/app.js";
import ApiError from "../../src/utils/error/api-error.js";
import ThumbnailController from "../../src/controllers/thumbnail-controller.js";

const logger = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => logger } }));

describe("Thumbnail routes", () => {
    it("forwards rejected controller promises without a wrapper", async () => {
        const error = new ApiError({ message: "Generation failed", apiError: "THUMBNAIL_GENERATION_FAILED" });
        const service = { create: vi.fn().mockRejectedValue(error), registerBatch: vi.fn() };
        const app = createApp({ thumbnailController: new ThumbnailController({ thumbnailService: service }) });
        const server = createServer(app);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        try {
            const address = server.address();
            if (!address || typeof address === "string") {
                throw new Error("Test server has no TCP address");
            }

            const response = await fetch(`http://127.0.0.1:${address.port}/thumbnail/media-id`, { method: "POST" });
            expect(response.status).toBe(500);
            await expect(response.json()).resolves.toEqual({
                code: "THUMBNAIL_GENERATION_FAILED",
                message: "Generation failed"
            });
        } finally {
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

    it("keeps unexpected request errors while excluding known JSON parser rejections", async () => {
        logger.error.mockClear();
        const error = Object.assign(new Error("Unexpected request failure"), { status: 400 });
        const service = { create: vi.fn().mockRejectedValue(error), registerBatch: vi.fn() };
        const app = createApp({ thumbnailController: new ThumbnailController({ thumbnailService: service }) });
        const server = createServer(app);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        try {
            const { port } = server.address() as AddressInfo;
            const baseUrl = `http://127.0.0.1:${port}/thumbnail`;
            for (const [body, status] of [
                ["{", 400],
                [" ".repeat(110_000), 413]
            ] as const) {
                const response = await fetch(`${baseUrl}/batches`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body
                });
                expect(response.status).toBe(status);
                await response.json();
            }

            expect(logger.error).not.toHaveBeenCalled();
            const failure = await fetch(`${baseUrl}/media-id`, { method: "POST" });
            expect(failure.status).toBe(400);
            await failure.json();
            expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ error }));
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        }
    });

    it("associates a thumbnail request and its completion with the same batch", async () => {
        const service = { create: vi.fn().mockResolvedValue(Buffer.from("image")), registerBatch: vi.fn() };
        const app = createApp({ thumbnailController: new ThumbnailController({ thumbnailService: service }) });
        const server = createServer(app);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        try {
            const { port } = server.address() as AddressInfo;
            const batch = "550e8400-e29b-41d4-a716-446655440000";
            const baseUrl = `http://127.0.0.1:${port}/thumbnail`;
            const registration = { id: batch, userId: "user-1", files: [{ id: "media-id", size: 42 }] };
            const registered = await fetch(`${baseUrl}/batches`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(registration)
            });
            expect(registered.status).toBe(204);
            expect(service.registerBatch).toHaveBeenCalledWith(registration);
            const created = await fetch(`${baseUrl}/media-id`, {
                method: "POST",
                headers: { "X-Thumbnail-Batch-Id": batch }
            });
            expect(created.status).toBe(200);
            expect(created.headers.get("content-type")).toBe("image/webp");
            expect(service.create).toHaveBeenCalledWith(expect.objectContaining({ id: "media-id", batchId: batch }));
        } finally {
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
});
