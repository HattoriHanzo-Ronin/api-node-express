import { WebSocket, WebSocketServer } from "ws";
import type { Server } from "node:http";
import type { RawData } from "ws";
import type VncGateway from "../vnc-gateway.js";
import type { AttachVncGatewayParams } from "../../../types/utils/vnc-gateway.js";
import type { BridgeVncConnectionParams, NoVncGatewayDependencies } from "../../../types/utils/no-vnc-gateway.js";
import LOG_EVENT from "../../../config/log-events.js";
import ApiError from "../../error/api-error.js";
import Logger from "../../logger/logger.js";

/**
 * Bridges authenticated noVNC WebSockets to local VNC sockets
 *
 * @author HattoriHanzo-Ronin
 */
export default class NoVncGateway implements VncGateway<Server> {
    private static readonly LOGGER = Logger.getLogger(NoVncGateway);
    private readonly routerSessionService: NoVncGatewayDependencies["routerSessionService"];
    private readonly webSocketServer: WebSocketServer;

    constructor({ routerSessionService }: NoVncGatewayDependencies) {
        this.routerSessionService = routerSessionService;
        this.webSocketServer = new WebSocketServer({ noServer: true });
    }

    /**
     * Attaches the VNC WebSocket upgrade handler to a HTTP server
     *
     * @param params.server HTTP server
     */
    attach({ server }: AttachVncGatewayParams<Server>) {
        server.on("upgrade", (request, socket, head) => {
            let url;
            try {
                url = new URL(request.url ?? "/", "http://localhost");
            } catch {
                socket.destroy();
                return;
            }

            const match = url.pathname.match(/^\/vnc\/([^/]+)\/socket$/);
            if (!match) {
                socket.destroy();
                return;
            }

            this.webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
                void this.bridge({ webSocket, sessionId: match[1], token: url.searchParams.get("token") ?? "" });
            });
        });
    }

    /**
     * Closes every active WebSocket
     */
    close() {
        this.webSocketServer.clients.forEach((client) => client.close());
        this.webSocketServer.close();
    }

    /**
     * Cancels pending connections and bridges viewer traffic while connected
     *
     * @param params.webSocket Viewer connection
     * @param params.sessionId Session identifier
     * @param params.token Viewer token
     */
    private async bridge({ webSocket, sessionId, token }: BridgeVncConnectionParams): Promise<void> {
        const { vncSocketFailed, vncConnectionFailed, vncDisconnected } = LOG_EVENT;
        let failureLogged = false;
        let vncSocket:
            Awaited<ReturnType<NoVncGatewayDependencies["routerSessionService"]["openVncSocket"]>> | undefined;
        const controller = new AbortController();
        webSocket.once("close", (code) => {
            controller.abort();
            vncSocket?.destroy();
            if (!failureLogged && (code === 1006 || code === 1011)) {
                NoVncGateway.LOGGER.warn({
                    event: vncDisconnected,
                    message: "VNC WebSocket disconnected unexpectedly",
                    context: `Session: ${sessionId}\nCode: ${code}`
                });
            }
        });
        webSocket.on("error", (error) => {
            failureLogged = true;
            controller.abort();
            vncSocket?.destroy();
            NoVncGateway.LOGGER.error({
                event: vncSocketFailed,
                message: "VNC WebSocket failed",
                context: `Session: ${sessionId}`,
                error
            });
        });
        try {
            vncSocket = await this.routerSessionService.openVncSocket({ sessionId, token, signal: controller.signal });
        } catch (error) {
            if (controller.signal.aborted) {
                return;
            }

            if (!(error instanceof ApiError)) {
                NoVncGateway.LOGGER.error({
                    event: vncConnectionFailed,
                    message: "VNC connection failed",
                    context: `Session: ${sessionId}`,
                    error
                });
            }

            webSocket.close(1008, "Sesión no válida");
            return;
        }

        if (controller.signal.aborted || webSocket.readyState !== WebSocket.OPEN) {
            vncSocket.destroy();
            return;
        }

        const connectedSocket = vncSocket;
        webSocket.on("message", (data: RawData) => {
            this.routerSessionService.refresh({ sessionId });
            connectedSocket.write(NoVncGateway.toBuffer(data));
        });
        connectedSocket.on("data", (data) => {
            this.routerSessionService.refresh({ sessionId });
            webSocket.send(data);
        });
        connectedSocket.once("close", () => webSocket.close());
        connectedSocket.once("error", (error) => {
            if (controller.signal.aborted || error.name === "AbortError") {
                return;
            }

            failureLogged = true;
            NoVncGateway.LOGGER.error({
                event: vncSocketFailed,
                message: "VNC socket failed",
                context: `Session: ${sessionId}`,
                error
            });
            webSocket.close(1011, "Conexión VNC cerrada");
        });
    }

    private static toBuffer(data: RawData): Buffer {
        if (Array.isArray(data)) {
            return Buffer.concat(data);
        }

        return data instanceof ArrayBuffer ? Buffer.from(data) : data;
    }
}
