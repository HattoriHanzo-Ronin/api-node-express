import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { describe, expect, it, vi } from "vitest";
import NoVncGateway from "../../../src/utils/gateways/impl/no-vnc-gateway.js";
import ApiError from "../../../src/utils/error/api-error.js";
import type RouterSessionService from "../../../src/services/router-session-service.js";
import type { Socket } from "node:net";

const logger = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => logger } }));

describe("NoVncGateway", () => {
    it("does not log an already transformed connection failure again", async () => {
        const error = new ApiError({ message: "VNC unavailable", cause: new Error("connection failed") });
        const routerSessionService = { openVncSocket: vi.fn().mockRejectedValue(error) };
        const gateway = new NoVncGateway({
            routerSessionService: routerSessionService as unknown as RouterSessionService<Socket>
        });
        const server = createServer();
        gateway.attach({ server });
        await new Promise<void>((resolve) => server.listen(0, resolve));
        vi.clearAllMocks();
        try {
            const { port } = server.address() as AddressInfo;
            const socket = new WebSocket(`ws://127.0.0.1:${port}/vnc/session/socket?token=private-token`);
            const [code] = await once(socket, "close");
            expect(code).toBe(1008);
            expect(logger.error).not.toHaveBeenCalled();
            expect(logger.info).not.toHaveBeenCalled();
        } finally {
            gateway.close();
            await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        }
    });

    it("records an unexpected connection failure without exposing it to the client", async () => {
        const error = new Error("VNC unavailable");
        const routerSessionService = { openVncSocket: vi.fn().mockRejectedValue(error) };
        const gateway = new NoVncGateway({
            routerSessionService: routerSessionService as unknown as RouterSessionService<Socket>
        });
        const server = createServer();
        gateway.attach({ server });
        await new Promise<void>((resolve) => server.listen(0, resolve));
        try {
            const { port } = server.address() as AddressInfo;
            const socket = new WebSocket(`ws://127.0.0.1:${port}/vnc/session/socket?token=private-token`);
            const [code, reason] = await once(socket, "close");
            expect(code).toBe(1008);
            expect(reason.toString()).toBe("Sesión no válida");
            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({ event: "router.vnc.connection_failed", error })
            );
        } finally {
            gateway.close();
            await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        }
    });

    it("does not report the resulting WebSocket close as another failure", async () => {
        const vncSocket = Object.assign(new EventEmitter(), { destroy: vi.fn(), write: vi.fn() });
        const routerSessionService = { openVncSocket: vi.fn().mockResolvedValue(vncSocket) };
        const gateway = new NoVncGateway({
            routerSessionService: routerSessionService as unknown as RouterSessionService<Socket>
        });
        const server = createServer();
        gateway.attach({ server });
        await new Promise<void>((resolve) => server.listen(0, resolve));
        vi.clearAllMocks();
        try {
            const { port } = server.address() as AddressInfo;
            const socket = new WebSocket(`ws://127.0.0.1:${port}/vnc/session/socket?token=private-token`);
            await once(socket, "open");
            await vi.waitFor(() => expect(routerSessionService.openVncSocket).toHaveBeenCalledOnce());
            const closed = once(socket, "close");
            vncSocket.emit("error", new Error("VNC failed"));
            await closed;
            await vi.waitFor(() => expect(vncSocket.destroy).toHaveBeenCalledOnce());
            expect(logger.error).toHaveBeenCalledOnce();
            expect(logger.warn).not.toHaveBeenCalled();
        } finally {
            gateway.close();
            await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        }
    });
    it("cancels a pending backend connection when the viewer closes", async () => {
        const backend = Promise.withResolvers<Socket>();
        const routerSessionService = { openVncSocket: vi.fn().mockReturnValue(backend.promise) };
        const gateway = new NoVncGateway({
            routerSessionService: routerSessionService as unknown as RouterSessionService<Socket>
        });
        const server = createServer();
        gateway.attach({ server });
        await new Promise<void>((resolve) => server.listen(0, resolve));
        try {
            const { port } = server.address() as AddressInfo;
            const viewer = new WebSocket(`ws://127.0.0.1:${port}/vnc/session/socket?token=token`);
            await once(viewer, "open");
            const signal = routerSessionService.openVncSocket.mock.calls[0][0].signal;
            const closed = once(viewer, "close");
            viewer.close();
            await closed;
            await vi.waitFor(() => expect(signal.aborted).toBe(true));
            const socket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
            backend.resolve(socket as unknown as Socket);
            await vi.waitFor(() => expect(socket.destroy).toHaveBeenCalledOnce());
        } finally {
            gateway.close();
            await new Promise<void>((resolve, reject) =>
                server.close((error) => {
                    if (error) {
                        reject(error);
                        return;
                    }
                    resolve();
                })
            );
        }
    });

    it("accepts a valid upgrade path without trusting the Host header", async () => {
        const routerSessionService = { openVncSocket: vi.fn().mockRejectedValue(new ApiError({ message: "invalid" })) };
        const gateway = new NoVncGateway({
            routerSessionService: routerSessionService as unknown as RouterSessionService<Socket>
        });
        const server = createServer();
        gateway.attach({ server });
        await new Promise<void>((resolve) => server.listen(0, resolve));
        try {
            const { port } = server.address() as AddressInfo;
            const viewer = new WebSocket(`ws://127.0.0.1:${port}/vnc/session/socket?token=token`, {
                headers: { Host: "[invalid" }
            });
            const [code] = await once(viewer, "close");
            expect(code).toBe(1008);
            expect(routerSessionService.openVncSocket).toHaveBeenCalledOnce();
        } finally {
            gateway.close();
            await new Promise<void>((resolve, reject) =>
                server.close((error) => {
                    if (error) {
                        reject(error);
                        return;
                    }
                    resolve();
                })
            );
        }
    });
    it("does not log the socket abort caused by closing the viewer", async () => {
        const backend = Object.assign(new EventEmitter(), { destroy: vi.fn(), write: vi.fn() });
        const routerSessionService = { openVncSocket: vi.fn().mockResolvedValue(backend) };
        const gateway = new NoVncGateway({
            routerSessionService: routerSessionService as unknown as RouterSessionService<Socket>
        });
        const server = createServer();
        gateway.attach({ server });
        await new Promise<void>((resolve) => server.listen(0, resolve));
        vi.clearAllMocks();
        try {
            const { port } = server.address() as AddressInfo;
            const viewer = new WebSocket(`ws://127.0.0.1:${port}/vnc/session/socket?token=token`);
            await once(viewer, "open");
            const closed = once(viewer, "close");
            viewer.close();
            await closed;
            await vi.waitFor(() => expect(backend.destroy).toHaveBeenCalledOnce());
            backend.emit("error", Object.assign(new Error("Connection cancelled"), { name: "AbortError" }));
            expect(logger.error).not.toHaveBeenCalled();
            expect(logger.warn).not.toHaveBeenCalled();
        } finally {
            gateway.close();
            await new Promise<void>((resolve, reject) =>
                server.close((error) => {
                    if (error) {
                        reject(error);
                        return;
                    }
                    resolve();
                })
            );
        }
    });
});
