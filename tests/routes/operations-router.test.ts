import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import OperationsController from "../../src/controllers/operations-controller.js";
import Middlewares from "../../src/middlewares/middlewares.js";
import createOperationsRouter from "../../src/routes/operations-router.js";
import type { VerifiedAccessToken } from "../../src/types/auth/auth-facade.js";

const ID = "550e8400-e29b-41d4-a716-446655440000";
const ITEM_PATH = `/devices/${ID}/items/${ID}`;
const TOKENS: Record<string, VerifiedAccessToken> = {
    ADMIN: { id: ID, roles: ["ADMIN"], scope: ["ADMIN"], iat: 1, exp: 2 },
    ADMIN_NET_SCOPE: { id: ID, roles: ["ADMIN"], scope: ["NET"], iat: 1, exp: 2 },
    ADMIN_FTP_SCOPE: { id: ID, roles: ["ADMIN"], scope: ["FTP"], iat: 1, exp: 2 },
    ADMIN_NET: { id: ID, roles: ["ADMIN", "NET"], scope: ["FTP"], iat: 1, exp: 2 },
    ADMIN_FTP: { id: ID, roles: ["ADMIN", "FTP"], scope: ["NET"], iat: 1, exp: 2 },
    NET: { id: ID, roles: ["NET"], iat: 1, exp: 2 },
    FTP: { id: ID, roles: ["FTP"], iat: 1, exp: 2 }
};

vi.mock("../../src/utils/logger/logger.js", () => ({
    default: { getLogger: () => ({ warn: vi.fn(), error: vi.fn() }) }
}));

describe("OperationsRouter", () => {
    let server: Server;
    let origin: string;

    beforeAll(async () => {
        const result = { version: "9", page: { data: [], page: 1, pageSize: 25, hasMore: false } };
        const operationsController = new OperationsController({
            operationsFacade: {
                getDevices: vi.fn().mockResolvedValue(result),
                getFailedDevices: vi.fn().mockResolvedValue(result),
                getFtp: vi.fn().mockResolvedValue(result),
                resolveOperationItem: vi.fn(),
                startWatching: vi.fn(),
                stopWatching: vi.fn()
            }
        });
        const requireAuth = Middlewares.requireAuth({
            accessTokenProvider: { create: vi.fn(), verify: ({ token }) => TOKENS[token] }
        });
        const app = express();
        app.use(Middlewares.json());
        app.use("/operations", createOperationsRouter({ operationsController, requireAuth }));
        app.use(Middlewares.errorHandler);
        server = app.listen(0, "127.0.0.1");
        await new Promise<void>((resolve) => server.once("listening", resolve));
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/operations`;
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it.each([
        ["GET", "/devices", [403, 403, 403, 200, 403, 403, 403]],
        ["GET", "/ftp", [403, 403, 403, 403, 200, 403, 403]],
        ["GET", "/devices/failed", [403, 403, 403, 200, 403, 200, 403]],
        ["PUT", ITEM_PATH, [403, 403, 403, 204, 403, 204, 403]],
        ["PATCH", ITEM_PATH, [403, 403, 403, 204, 403, 204, 403]]
    ] as const)("enforces roles for %s %s", async (method, path, expected) => {
        const statuses = await Promise.all(
            Object.keys(TOKENS).map(async (role) => {
                const response = await fetch(`${origin}${path}`, {
                    method,
                    headers: { Authorization: `Bearer ${role}`, "Content-Type": "application/json" },
                    body: method === "GET" ? undefined : JSON.stringify({ resolved: true })
                });
                await response.text();
                expect(response.headers.get("Data-Version")).toBe(response.status === 200 ? "9" : null);
                return response.status;
            })
        );
        expect(statuses).toEqual(expected);
    });
});
