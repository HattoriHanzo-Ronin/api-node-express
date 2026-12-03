import ENV from "../../../config/environment.js";
import type { Server, Socket } from "node:net";
import type SocketGateway from "../socket-gateway.js";
import type { SftpMonitorGatewayDependencies } from "../../../types/utils/sftp-monitor-gateway.js";
import LOG_EVENT from "../../../config/log-events.js";
import Logger from "../../logger/logger.js";

const { sftpMonitorMaxMessageBytes } = ENV;

/**
 * Receives events from the local SFTP monitor
 *
 * @author HattoriHanzo-Ronin
 */
export default class SftpMonitorGateway implements SocketGateway<Server> {
    private static readonly LOGGER = Logger.getLogger(SftpMonitorGateway);
    private readonly sftpMonitorService: SftpMonitorGatewayDependencies["sftpMonitorService"];
    private server?: Server;
    private socket?: Socket;
    private readonly onConnection = this.handleConnection.bind(this);

    constructor({ sftpMonitorService }: SftpMonitorGatewayDependencies) {
        this.sftpMonitorService = sftpMonitorService;
    }

    /**
     * Attaches the gateway to a server
     *
     * @param params.server Server that receives gateway connections
     */
    attach({ server }: { server: Server }) {
        this.server = server;
        server.on("connection", this.onConnection);
    }

    /**
     * Closes active gateway connections
     */
    close() {
        this.server?.off("connection", this.onConnection);
        this.server = undefined;
        if (this.socket) {
            this.sftpMonitorService.setReady({ ready: false });
            this.socket.destroy();
            this.socket = undefined;
        }
    }

    private handleConnection(socket: Socket): void {
        if (this.socket) {
            socket.destroy();
            return;
        }

        this.socket = socket;
        this.sftpMonitorService.setReady({ ready: true });
        socket.setEncoding("utf8");
        let buffer = "";
        const disconnect = () => {
            if (this.socket === socket) {
                this.socket = undefined;
                this.sftpMonitorService.setReady({ ready: false });
            }
        };
        socket.on("data", (data: string) => {
            buffer += data;
            let newline = buffer.indexOf("\n");
            while (newline !== -1) {
                const message = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 1);
                if (Buffer.byteLength(message, "utf8") > sftpMonitorMaxMessageBytes) {
                    disconnect();
                    SftpMonitorGateway.closeOversizedMessage(socket);
                    return;
                }

                this.sftpMonitorService.receive({ message });
                newline = buffer.indexOf("\n");
            }

            if (Buffer.byteLength(buffer, "utf8") > sftpMonitorMaxMessageBytes) {
                disconnect();
                SftpMonitorGateway.closeOversizedMessage(socket);
            }
        });
        socket.on("error", (error) => {
            SftpMonitorGateway.LOGGER.error({
                event: LOG_EVENT.sftpMonitorConnectionFailed,
                message: "SFTP monitor connection failed",
                error
            });
            disconnect();
            socket.destroy();
        });
        socket.once("end", disconnect);
        socket.once("close", disconnect);
    }

    private static closeOversizedMessage(socket: Socket): void {
        SftpMonitorGateway.LOGGER.warn({
            event: LOG_EVENT.sftpMonitorMessageTooLarge,
            message: "SFTP monitor message exceeded the buffer limit",
            context: `Limit: ${sftpMonitorMaxMessageBytes} bytes`
        });
        socket.destroy();
    }
}
