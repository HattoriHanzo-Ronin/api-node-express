import { chmod, lstat, unlink } from "node:fs/promises";
import { createConnection } from "node:net";
import type { SftpMonitorSocketDependencies } from "../../types/utils/sftp-monitor-socket.js";

/**
 * Manages the local SFTP monitor socket
 *
 * @author HattoriHanzo-Ronin
 */
export default class SftpMonitorSocket {
    private static readonly PROBE_TIMEOUT = 1000;
    private readonly dependencies: SftpMonitorSocketDependencies;

    constructor(dependencies: SftpMonitorSocketDependencies) {
        this.dependencies = dependencies;
    }

    /**
     * Starts listening for the monitor
     */
    async listen(): Promise<void> {
        await this.removeStaleSocket();
        const { server, socketPath } = this.dependencies;
        await new Promise<void>((resolve, reject) => {
            const onError = (error: Error) => {
                server.off("listening", onListening);
                reject(error);
            };
            const onListening = () => {
                server.off("error", onError);
                resolve();
            };
            server.once("error", onError);
            server.once("listening", onListening);
            server.listen(socketPath);
        });
        try {
            await chmod(socketPath, 0o660);
        } catch (error) {
            await this.close();
            throw error;
        }
    }

    /**
     * Stops listening for the monitor
     */
    async close(): Promise<void> {
        const { server } = this.dependencies;
        if (!server.listening) {
            return;
        }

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

    /**
     * Removes the existing socket only when its server is no longer listening
     */
    private async removeStaleSocket(): Promise<void> {
        const { socketPath } = this.dependencies;
        let existing;
        try {
            existing = await lstat(socketPath);
        } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") {
                return;
            }

            throw error;
        }

        if (!existing.isSocket()) {
            throw new Error("SFTP monitor path already exists and is not a socket");
        }

        const active = await new Promise<boolean>((resolve, reject) => {
            const client = createConnection(socketPath);
            client.once("connect", () => {
                client.destroy();
                resolve(true);
            });
            client.once("error", (error) => {
                if ("code" in error && error.code === "ECONNREFUSED") {
                    resolve(false);
                    return;
                }

                reject(error);
            });
            client.setTimeout(SftpMonitorSocket.PROBE_TIMEOUT, () => {
                client.destroy();
                reject(new Error("Timed out checking the SFTP monitor socket"));
            });
        });
        if (active) {
            throw new Error("SFTP monitor socket is already in use");
        }

        const current = await lstat(socketPath);
        if (!current.isSocket() || current.dev !== existing.dev || current.ino !== existing.ino) {
            throw new Error("SFTP monitor socket changed during startup");
        }

        await unlink(socketPath);
    }
}
