import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import type { ByteRange, ThumbnailServiceTestState } from "../types/thumbnail-service.js";

const require = createRequire(import.meta.url);
const ffmpegPath = require("ffmpeg-static") as string | null;

describe("ThumbnailService", () => {
    const paths: (string | undefined)[] = [];
    const ranges: (string | undefined)[] = [];
    let fixtureDir = "";
    let fixture = "";
    let server: ThumbnailServiceTestState["server"];
    let service: ThumbnailServiceTestState["service"];

    beforeAll(async () => {
        fixtureDir = await mkdtemp(path.join(tmpdir(), "thumbnail-generator-test-"));
        fixture = path.join(fixtureDir, "video.mp4");
        if (!ffmpegPath) {
            throw new Error("ffmpeg-static is unavailable");
        }

        await promisify(execFile)(ffmpegPath, [
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=640x360",
            "-t",
            "1",
            "-c:v",
            "mpeg4",
            fixture
        ]);
        const { size } = await stat(fixture);
        server = createServer(async (request, response) => {
            paths.push(request.url);
            ranges.push(request.headers.range);
            const { start, end, partial } = getRange(request.headers.range, size);
            const headers: Record<string, string | number> = {
                "Accept-Ranges": "bytes",
                "Content-Length": end - start + 1
            };
            if (partial) {
                headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
            }

            response.writeHead(partial ? 206 : 200, headers);
            if (request.method === "HEAD") {
                response.end();
                return;
            }

            await pipeline(createReadStream(fixture, { start, end }), response);
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        process.env.PORT = "3000";
        process.env.API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        process.env.LOG_LEVEL = "info";
        process.env.LOG_DIRECTORY = "/tmp/thumbnail-test-logs";
        process.env.LOG_RETENTION_WEEKS = "8";
        process.env.LOG_MAX_DEPTH = "8";
        process.env.LOG_MAX_STRING_LENGTH = "2048";
        process.env.LOG_MAX_COLLECTION_ENTRIES = "50";
        process.env.LOG_CLEANUP_WEEKDAY = "1";
        process.env.LOG_CLEANUP_HOUR = "0";
        process.env.THUMBNAIL_INITIAL_CONCURRENCY = "20";
        process.env.THUMBNAIL_CPU_TARGET = "80";
        process.env.THUMBNAIL_MEMORY_TARGET = "80";
        process.env.THUMBNAIL_SCHEDULER_INTERVAL = "1000";
        process.env.THUMBNAIL_MAX_OUTPUT_SIZE = "5242880";
        process.env.THUMBNAIL_MAX_PIXELS = "40000000";
        process.env.THUMBNAIL_TIMEOUT = "30000";
        const { default: DefaultThumbnailService } =
            await import("../../src/services/impl/default-thumbnail-service.js");
        service = new DefaultThumbnailService();
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
        if (fixtureDir) {
            await rm(fixtureDir, { recursive: true, force: true });
        }
    });

    it("should create a JPEG using HTTP range requests", async () => {
        const thumbnail = await service.create({ id: "550e8400-e29b-41d4-a716-446655440000" });
        expect(thumbnail.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
        expect(ranges.some(Boolean)).toBe(true);
        expect(paths).toContain("/ftp/media/550e8400-e29b-41d4-a716-446655440000");
    });
});

function getRange(source: string | undefined, size: number): ByteRange {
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
