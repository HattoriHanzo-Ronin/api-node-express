import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import SftpMonitorGateway from "../../../src/utils/gateways/impl/sftp-monitor-gateway.js";

const LOGGER = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock("../../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => LOGGER } }));

const ENV = vi.hoisted(() => ({ sftpMonitorMaxMessageBytes: 128 }));
vi.mock("../../../src/config/environment.js", () => ({ default: ENV }));

function socket() {
    return Object.assign(new EventEmitter(), { setEncoding: vi.fn(), destroy: vi.fn() });
}

describe("SFTP monitor gateway", () => {
    it("receives events over a Unix socket", async () => {
        const directory = await mkdtemp(path.join(tmpdir(), "sftp-monitor-test-"));
        const server = createServer();
        const sftpMonitorService = { setReady: vi.fn(), receive: vi.fn() };
        const gateway = new SftpMonitorGateway({ sftpMonitorService });
        gateway.attach({ server });
        try {
            const socketPath = path.join(directory, "monitor.unix");
            await new Promise((resolve, reject) => server.once("error", reject).listen(socketPath, resolve));
            const client = createConnection(socketPath);
            await new Promise((resolve, reject) => client.once("connect", resolve).once("error", reject));
            const message = Buffer.from('{"message":"árbol"}\n');
            const split = message.indexOf(Buffer.from("á")) + 1;
            client.write(message.subarray(0, split));
            client.write(message.subarray(split));
            await vi.waitFor(() => {
                expect(sftpMonitorService.receive).toHaveBeenCalledWith({ message: '{"message":"árbol"}' });
            });
            client.destroy();
        } finally {
            gateway.close();
            await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
            await rm(directory, { recursive: true, force: true });
        }
    });

    it("receives fragmented and concatenated lines and handles reconnection", () => {
        const server = new EventEmitter();
        const sftpMonitorService = { setReady: vi.fn(), receive: vi.fn() };
        const gateway = new SftpMonitorGateway({ sftpMonitorService });
        gateway.attach({ server });
        const first = socket();
        server.emit("connection", first);
        first.emit("data", '{"first":');
        first.emit("data", '1}\n{"second":2}\n');
        expect(sftpMonitorService.receive.mock.calls).toEqual([
            [{ message: '{"first":1}' }],
            [{ message: '{"second":2}' }]
        ]);
        const duplicate = socket();
        server.emit("connection", duplicate);
        expect(duplicate.destroy).toHaveBeenCalledOnce();
        first.emit("close");
        const second = socket();
        server.emit("connection", second);
        expect(sftpMonitorService.setReady.mock.calls).toEqual([
            [{ ready: true }],
            [{ ready: false }],
            [{ ready: true }]
        ]);
        gateway.close();
        expect(second.destroy).toHaveBeenCalledOnce();
        expect(sftpMonitorService.setReady).toHaveBeenLastCalledWith({ ready: false });
    });

    it("closes a connection that exceeds the buffer limit", () => {
        const server = new EventEmitter();
        const gateway = new SftpMonitorGateway({ sftpMonitorService: { setReady: vi.fn(), receive: vi.fn() } });
        gateway.attach({ server });
        const client = socket();
        server.emit("connection", client);
        client.emit("data", "a".repeat(ENV.sftpMonitorMaxMessageBytes + 1));
        expect(client.destroy).toHaveBeenCalledOnce();
        expect(LOGGER.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "sftp.monitor.message.too_large" }));
        gateway.close();
    });

    it("records the original connection error and marks the monitor unavailable", () => {
        const server = new EventEmitter();
        const sftpMonitorService = { setReady: vi.fn(), receive: vi.fn() };
        const gateway = new SftpMonitorGateway({ sftpMonitorService });
        gateway.attach({ server });
        const client = socket();
        const error = new Error("Connection failed");
        server.emit("connection", client);
        client.emit("error", error);
        client.emit("close");
        expect(LOGGER.error).toHaveBeenCalledWith(
            expect.objectContaining({ event: "sftp.monitor.connection.failed", error })
        );
        expect(sftpMonitorService.setReady).toHaveBeenCalledTimes(2);
        expect(sftpMonitorService.setReady).toHaveBeenLastCalledWith({ ready: false });
        gateway.close();
    });
});
