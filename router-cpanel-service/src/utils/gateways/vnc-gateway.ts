import type { AttachVncGatewayParams } from "../../types/utils/vnc-gateway.js";

/**
 * VNC gateway contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface VncGateway<Server> {
    /**
     * Attaches the VNC WebSocket upgrade handler to a HTTP server
     *
     * @param params.server HTTP server
     */
    attach(params: AttachVncGatewayParams<Server>): void;

    /**
     * Closes every active WebSocket
     */
    close(): void;
}
