import { beforeEach, describe, expect, it, vi } from "vitest";

const logger = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => logger } }));
import type { WebSocket } from "ws";
import { USER_ROLE } from "../../src/config/constants.js";
import SocketSessionsFacade from "../../src/facades/impl/default-socket-sessions-facade.js";

const createServiceMock = () => ({
    connect: vi.fn(),
    subscribe: vi.fn(),
    notify: vi.fn(),
    create: vi.fn(),
    refresh: vi.fn(),
    disconnect: vi.fn(),
    close: vi.fn(),
    invalidate: vi.fn(),
    closeAll: vi.fn()
});

describe("SocketSessionsFacade", () => {
    let socketSessionsService: ReturnType<typeof createServiceMock>;
    let facade: SocketSessionsFacade;

    beforeEach(() => {
        vi.clearAllMocks();
        socketSessionsService = createServiceMock();
        facade = new SocketSessionsFacade({ socketSessionsService });
    });

    it("should subscribe an authenticated socket to authorized entities", async () => {
        const authUser = { id: "user-id", roles: [USER_ROLE.net], iat: 1_800_000_000, exp: 1_900_000_000 };
        const webSocket = {} as WebSocket;
        await facade.subscribe({ authUser, entities: ["devices", "whitelist"], id: "session-id", webSocket });
        expect(socketSessionsService.connect).toHaveBeenCalledWith({ authUser, id: "session-id", webSocket });
        expect(socketSessionsService.subscribe).toHaveBeenCalledWith({
            id: "session-id",
            webSocket,
            entities: ["devices", "whitelist"]
        });
    });

    it("should reject a subscription without its required role", async () => {
        await expect(
            facade.subscribe({
                authUser: { id: "user-id", roles: [USER_ROLE.net], iat: 1_800_000_000, exp: 1_900_000_000 },
                entities: ["users"],
                id: "session-id",
                webSocket: {} as WebSocket
            })
        ).rejects.toMatchObject({ code: "ACL_PERMISSION_DENIED" });
        expect(socketSessionsService.connect).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({ event: "authorization.denied", context: "User: user-id\nEntities: users" })
        );
    });

    it("publishes the supplied committed versions", () => {
        facade.notify({ versions: { devices: "2", whitelist: "3" } });

        expect(socketSessionsService.notify).toHaveBeenCalledWith({ entity: "devices", data: { version: "2" } });
        expect(socketSessionsService.notify).toHaveBeenCalledWith({ entity: "whitelist", data: { version: "3" } });
        expect(socketSessionsService.notify).toHaveBeenCalledTimes(2);
    });

    it("requires the ADMIN role and ADMIN scope to subscribe to logs", async () => {
        const session = { id: "session-id", webSocket: {} as WebSocket };
        const authUser = { id: "user-id", roles: [USER_ROLE.admin], iat: 1_800_000_000, exp: 1_900_000_000 };
        await expect(
            facade.subscribe({ ...session, entities: ["logs"], authUser: { ...authUser, scope: [USER_ROLE.net] } })
        ).rejects.toMatchObject({ code: "ACL_PERMISSION_DENIED" });
        expect(socketSessionsService.connect).not.toHaveBeenCalled();

        await facade.subscribe({ ...session, entities: ["logs"], authUser: { ...authUser, scope: [USER_ROLE.admin] } });
        expect(socketSessionsService.subscribe).toHaveBeenCalledWith({ ...session, entities: ["logs"] });
    });

    it("skips notification when there are no committed versions", () => {
        facade.notify({ versions: {} });
        expect(socketSessionsService.notify).not.toHaveBeenCalled();
    });

    it("allows NET to subscribe only to the failed history and requires ADMIN as well for the general history", async () => {
        const session = { id: "session-id", webSocket: {} as WebSocket };
        const authUser = { id: "user-id", roles: [USER_ROLE.net], iat: 1_800_000_000, exp: 1_900_000_000 };
        await expect(facade.subscribe({ ...session, authUser, entities: ["device_operations"] })).rejects.toMatchObject(
            {
                status: 403
            }
        );
        await facade.subscribe({ ...session, authUser, entities: ["failed_device_operations"] });
        await facade.subscribe({
            ...session,
            authUser: { ...authUser, roles: [USER_ROLE.admin, USER_ROLE.net], scope: [USER_ROLE.ftp] },
            entities: ["device_operations"]
        });
        expect(socketSessionsService.subscribe).toHaveBeenCalledTimes(2);
    });

    it("should publish private entity changes for their owner", () => {
        facade.notify({ entity: "ftp", data: { dir: "files" }, ownerId: "user-id" });
        expect(socketSessionsService.notify).toHaveBeenCalledWith({
            entity: "ftp",
            data: { dir: "files" },
            ownerId: "user-id"
        });
    });
});
