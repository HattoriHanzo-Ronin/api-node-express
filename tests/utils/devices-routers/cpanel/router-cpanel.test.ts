import { afterEach, describe, expect, it, vi } from "vitest";

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock("../../../../src/utils/logger/logger.js", () => {
    return {
        default: { getLogger: () => logger }
    };
});
import RouterCpanelClient from "../../../../src/utils/devices-routers/cpanel/impl/router-cpanel-client.js";

describe("RouterCpanelClient", () => {
    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it("should forward session creation to the internal service", async () => {
        const fetchMock = vi
            .fn()
            .mockResolvedValue(new Response(JSON.stringify({ id: "session-id" }), { status: 201 }));
        vi.stubGlobal("fetch", fetchMock);
        const routerCpanel = new RouterCpanelClient({ routerCpanelServiceUrl: "http://router-cpanel-service:3000" });
        await expect(
            routerCpanel.create({
                ownerId: "user-id",
                routerName: "Router",
                routerIp: "192.168.1.1",
                routerPassword: "secret",
                clientType: "mobile",
                theme: "dark"
            })
        ).resolves.toEqual({ id: "session-id" });
        expect(fetchMock).toHaveBeenCalledWith(
            new URL("/sessions", "http://router-cpanel-service:3000"),
            expect.objectContaining({
                method: "POST",
                body: expect.stringContaining('"theme":"dark"')
            })
        );
    });

    it("records an invalid upstream error response once and preserves its HTTP status and cause", async () => {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>Bad gateway</html>", { status: 502 })));
        const routerCpanel = new RouterCpanelClient({ routerCpanelServiceUrl: "http://router-cpanel-service:3000" });
        await expect(routerCpanel.close({ sessionId: "session-id", ownerId: "user-id" })).rejects.toMatchObject({
            code: "ROUTER_CPANEL_SESSION_FAILED",
            status: 502,
            cause: expect.any(SyntaxError)
        });
        expect(logger.error).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                event: "router.cpanel.connection.failed",
                context: "Method: DELETE\nRoute: /sessions/session-id\nHTTP status: 502",
                error: expect.any(SyntaxError)
            })
        );
    });

    it.each([null, { error: "Bad gateway" }])("records an unexpected JSON error payload (%s)", async (payload) => {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(payload, { status: 502 })));
        const routerCpanel = new RouterCpanelClient({ routerCpanelServiceUrl: "http://router-cpanel-service:3000" });
        await expect(routerCpanel.close({ sessionId: "session-id", ownerId: "user-id" })).rejects.toMatchObject({
            code: "ROUTER_CPANEL_SESSION_FAILED",
            status: 502,
            cause: expect.any(Error)
        });
        expect(logger.error).toHaveBeenCalledOnce();
    });

    it("propagates an error already identified by the service without logging it twice", async () => {
        vi.stubGlobal(
            "fetch",
            vi
                .fn()
                .mockResolvedValue(
                    Response.json({ code: "ROUTER_SESSION_FAILED", message: "Fallo del panel" }, { status: 500 })
                )
        );
        const routerCpanel = new RouterCpanelClient({ routerCpanelServiceUrl: "http://router-cpanel-service:3000" });
        await expect(routerCpanel.close({ sessionId: "session-id", ownerId: "user-id" })).rejects.toMatchObject({
            code: "ROUTER_SESSION_FAILED",
            message: "Fallo del panel",
            status: 500
        });
        expect(logger.error).not.toHaveBeenCalled();
    });

    it("should translate an unavailable internal service", async () => {
        const error = new Error("Connection refused");
        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(error));
        const routerCpanel = new RouterCpanelClient({ routerCpanelServiceUrl: "http://router-cpanel-service:3000" });
        await expect(routerCpanel.close({ sessionId: "session-id", ownerId: "user-id" })).rejects.toMatchObject({
            code: "ROUTER_CPANEL_SERVICE_UNAVAILABLE",
            status: 500
        });
        expect(logger.error).toHaveBeenCalledOnce();
        expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ error }));
    });
});
