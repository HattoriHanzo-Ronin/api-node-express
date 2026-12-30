import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { appendFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import LogsController from "../../src/controllers/logs-controller.js";
import DefaultLogsFacade from "../../src/facades/impl/default-logs-facade.js";
import DefaultSocketSessionsFacade from "../../src/facades/impl/default-socket-sessions-facade.js";
import Middlewares from "../../src/middlewares/middlewares.js";
import createLogsRouter from "../../src/routes/logs-router.js";
import DefaultLogsService from "../../src/services/impl/default-logs-service.js";
import DefaultSocketSessionsService from "../../src/services/impl/default-socket-sessions-service.js";
import type { VerifiedAccessToken } from "../../src/types/auth/auth-facade.js";

const ID = "550e8400-e29b-41d4-a716-446655440000";
const TOKENS: Record<string, VerifiedAccessToken> = {
    ADMIN: { id: ID, roles: ["ADMIN"], scope: ["ADMIN"], iat: 1, exp: 2 },
    ADMIN_NET_SCOPE: { id: ID, roles: ["ADMIN"], scope: ["NET"], iat: 1, exp: 2 },
    NET: { id: ID, roles: ["NET"], iat: 1, exp: 2 }
};
const ADMIN_HEADERS = { Authorization: "Bearer ADMIN" };
const DAY = "2026-12-10";
const RECORDS = Array.from({ length: 12 }, (_, index) => {
    return {
        timestamp: `${DAY}T00:00:${String(index).padStart(2, "0")}.000Z`,
        source: "Test",
        event: "test",
        service: "main-api",
        level: index % 2 === 0 ? "info" : "warn",
        message: `Record ${index}`,
        context: "Router: test\nOperation: list",
        error: { code: 4, cause: { message: "Info" } }
    };
});

const logger = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock("../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => logger } }));
vi.mock("../../src/config/environment.js", () => ({
    default: { protectedUsers: {}, socketMaxConnections: 300 }
}));

describe("LogsRouter", () => {
    let directory: string;
    let server: Server;
    let origin: string;
    let logsFacade: DefaultLogsFacade;
    const socketSessionsFacade = new DefaultSocketSessionsFacade({
        socketSessionsService: new DefaultSocketSessionsService()
    });
    const notify = vi.spyOn(socketSessionsFacade, "notify");

    beforeAll(async () => {
        directory = await mkdtemp(join(tmpdir(), "api-logs-"));
        const mainLogDirectory = join(directory, "api-node-express");
        const logServicesDirectory = join(directory, "services");
        const logsMonth = join(mainLogDirectory, "2026-12");
        const thumbnailMonth = join(logServicesDirectory, "thumbnail-generator", "2026-12");
        const routerMonth = join(logServicesDirectory, "router-cpanel-service", "2026-12");
        await Promise.all([
            mkdir(logsMonth, { recursive: true }),
            mkdir(thumbnailMonth, { recursive: true }),
            mkdir(routerMonth, { recursive: true })
        ]);
        await Promise.all([
            writeFile(join(logsMonth, `${DAY}.log`), RECORDS.map((record) => JSON.stringify(record)).join("\n") + "\n"),
            writeFile(join(logsMonth, "2026-12-09.log"), ""),
            writeFile(join(logsMonth, "2026-12-99.log"), ""),
            writeFile(join(routerMonth, `${DAY}.log`), "Invalid JSON\n"),
            writeFile(
                join(thumbnailMonth, `${DAY}.log`),
                JSON.stringify({ ...RECORDS[0], service: "thumbnail-generator" }) + "\n"
            )
        ]);
        logsFacade = new DefaultLogsFacade({
            logsService: new DefaultLogsService({ logDirectory: mainLogDirectory, logServicesDirectory }),
            socketSessionsFacade
        });
        const logsController = new LogsController({ logsFacade });
        const requireAuth = Middlewares.requireAuth({
            accessTokenProvider: { create: vi.fn(), verify: ({ token }) => TOKENS[token] }
        });
        const app = express();
        app.use("/api/logs", createLogsRouter({ logsController, requireAuth }));
        app.use(Middlewares.errorHandler);
        server = app.listen(0, "127.0.0.1");
        await new Promise<void>((resolve) => server.once("listening", resolve));
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/logs`;
    });

    afterAll(async () => {
        logsFacade?.stopWatching();
        if (server) {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }

        if (directory) {
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each([
        [undefined, 401],
        ["Bearer ADMIN_NET_SCOPE", 403],
        ["Bearer NET", 403]
    ])("requires the ADMIN role and ADMIN scope (%s)", async (authorization, status) => {
        const headers = authorization === undefined ? undefined : { Authorization: authorization };
        const response = await fetch(`${origin}?service=main-api`, { headers });
        expect(response.status).toBe(status);
        await response.arrayBuffer();
    });

    it("requires the ADMIN scope before returning method not allowed", async () => {
        const response = await fetch(origin, { method: "HEAD", headers: { Authorization: "Bearer ADMIN_NET_SCOPE" } });
        expect(response.status).toBe(403);
    });

    it("lists available dates newest first and reads the selected service folder", async () => {
        const response = await fetch(`${origin}?service=main-api`, { headers: ADMIN_HEADERS });
        expect(response.status).toBe(200);
        expect(response.headers.get("ETag")).toBeNull();
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        await expect(response.json()).resolves.toEqual([DAY, "2026-12-09"]);

        const thumbnailResponse = await fetch(`${origin}?service=thumbnail-generator&date=${DAY}`, {
            headers: ADMIN_HEADERS
        });
        await expect(thumbnailResponse.json()).resolves.toEqual({
            records: [{ ...RECORDS[0], service: "thumbnail-generator" }],
            nextPage: null,
            totalPages: 1
        });
    });

    it("keeps pagination, ETags, level filtering and structured records", async () => {
        const url = `${origin}?service=main-api&date=${DAY}`;
        const newestFirst = RECORDS.toReversed();
        const response = await fetch(url, { headers: ADMIN_HEADERS });
        const etag = response.headers.get("ETag");
        expect(response.status).toBe(200);
        expect(etag).toMatch(/^".+"$/);
        expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
        await expect(response.json()).resolves.toEqual({
            records: newestFirst.slice(0, 10),
            nextPage: 2,
            totalPages: 2
        });

        const cached = await fetch(url, { headers: { ...ADMIN_HEADERS, "If-None-Match": etag! } });
        expect(cached.status).toBe(304);
        expect(cached.headers.get("ETag")).toBe(etag);
        expect(cached.headers.get("Data-Version")).toBe(response.headers.get("Data-Version"));
        await expect(cached.text()).resolves.toBe("");

        const nextPage = await fetch(`${url}&page=2`, { headers: ADMIN_HEADERS });
        await expect(nextPage.json()).resolves.toEqual({
            records: newestFirst.slice(10),
            nextPage: null,
            totalPages: 2
        });

        const filtered = await fetch(`${url}&level=warn`, { headers: ADMIN_HEADERS });
        await expect(filtered.json()).resolves.toEqual({
            records: newestFirst.filter(({ level }) => level === "warn"),
            nextPage: null,
            totalPages: 1
        });
    });

    it.each([
        ["service=main-api&level=warn", 400, "Invalid log query"],
        ["service=main-api&date=2026-02-30", 400, "Invalid log query"],
        ["service=main-api&date=2026-12-08", 404, "Logs not found"],
        [`service=router-cpanel-service&date=${DAY}`, 500, "Unable to read local logs"]
    ])("preserves the query error response for %s", async (query, status, error) => {
        const response = await fetch(`${origin}?${query}`, { headers: ADMIN_HEADERS });
        expect(response.status).toBe(status);
        await expect(response.json()).resolves.toEqual({ error });
    });

    it.each([
        ["thumbnail-generator", "root"],
        ["thumbnail-generator", "service"],
        ["router-cpanel-service", "root"],
        ["router-cpanel-service", "service"]
    ])("records the original filesystem error when the %s log %s is missing", async (service, missing) => {
        const servicesDirectory = join(directory, "services");
        const unavailable = missing === "root" ? servicesDirectory : join(servicesDirectory, service);
        const movedDirectory = join(directory, "services-unavailable");
        await rename(unavailable, movedDirectory);
        logger.error.mockClear();
        try {
            const response = await fetch(`${origin}?service=${service}`, { headers: ADMIN_HEADERS });
            expect(response.status).toBe(500);
            await expect(response.json()).resolves.toEqual({ error: "Unable to read local logs" });
            expect(logger.error).toHaveBeenCalledExactlyOnceWith({
                event: "logs.read.failed",
                message: "Failed to read local logs",
                context: `Service: ${service}`,
                error: expect.objectContaining({
                    code: "ENOENT",
                    syscall: "scandir",
                    path: join(servicesDirectory, service)
                })
            });
        } finally {
            await rename(movedDirectory, unavailable);
        }
    });

    it("returns an empty list for an existing service directory without log files", async () => {
        const serviceDirectory = join(directory, "services", "thumbnail-generator");
        const movedDirectory = join(directory, "thumbnail-logs-backup");
        await rename(serviceDirectory, movedDirectory);
        await mkdir(serviceDirectory);
        try {
            const response = await fetch(`${origin}?service=thumbnail-generator`, { headers: ADMIN_HEADERS });
            expect(response.status).toBe(200);
            await expect(response.json()).resolves.toEqual([]);
        } finally {
            await rm(serviceDirectory, { recursive: true });
            await rename(movedDirectory, serviceDirectory);
        }
    });

    it("does not log a missing requested date as an unexpected read failure", async () => {
        logger.error.mockClear();
        const response = await fetch(`${origin}?service=main-api&date=2026-12-08`, { headers: ADMIN_HEADERS });
        expect(response.status).toBe(404);
        await expect(response.json()).resolves.toEqual({ error: "Logs not found" });
        expect(logger.error).not.toHaveBeenCalled();
    });

    it("returns method not allowed for an authenticated request that is not GET", async () => {
        const response = await fetch(origin, { method: "POST", headers: ADMIN_HEADERS });
        expect(response.status).toBe(405);
        expect(response.headers.get("Allow")).toBe("GET");
        await expect(response.json()).resolves.toEqual({ error: "Method not allowed" });
    });

    it("publishes the new service version when a log file grows", async () => {
        const url = `${origin}?service=main-api`;
        const initial = await fetch(url, { headers: ADMIN_HEADERS });
        const initialVersion = initial.headers.get("Data-Version");
        expect(initialVersion).toMatch(/^[a-f0-9]{64}$/);
        await initial.json();
        await appendFile(
            join(directory, "api-node-express", "2026-12", `${DAY}.log`),
            JSON.stringify(RECORDS[0]) + "\n"
        );

        const updated = await fetch(url, { headers: ADMIN_HEADERS });
        const version = updated.headers.get("Data-Version");
        expect(version).not.toBe(initialVersion);
        await expect(updated.json()).resolves.toEqual([DAY, "2026-12-09"]);
        await vi.waitFor(
            () =>
                expect(notify).toHaveBeenCalledExactlyOnceWith({
                    entity: "logs",
                    data: { service: "main-api", version }
                }),
            { timeout: 7_000 }
        );

        const nextDay = "2026-12-11";
        await writeFile(join(directory, "api-node-express", "2026-12", `${nextDay}.log`), "");
        const latest = await fetch(url, { headers: ADMIN_HEADERS });
        expect(latest.headers.get("Data-Version")).not.toBe(version);
        await expect(latest.json()).resolves.toEqual([nextDay, DAY, "2026-12-09"]);
    }, 10_000);
});
