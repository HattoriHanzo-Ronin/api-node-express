import { spawn } from "node:child_process";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import SftpMonitorSocket from "../../../src/utils/connection/sftp-monitor-socket.js";

vi.mock("../../../src/config/environment.js", () => ({ default: { sftpMonitorProbeTimeout: 1000 } }));

describe("SFTP monitor socket", () => {
    it("starts and closes the Unix socket without replacing an active server", async () => {
        const directory = await mkdtemp(path.join(tmpdir(), "sftp-monitor-server-"));
        const socketPath = path.join(directory, "monitor.unix");
        const first = new SftpMonitorSocket({ server: createServer(), socketPath });
        const second = new SftpMonitorSocket({ server: createServer(), socketPath });
        try {
            await first.listen();
            expect((await lstat(socketPath)).mode & 0o777).toBe(0o660);
            await expect(second.listen()).rejects.toThrow("already in use");
        } finally {
            await second.close();
            await first.close();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it("replaces a socket left by a terminated server", async () => {
        const directory = await mkdtemp(path.join(tmpdir(), "sftp-monitor-server-"));
        const socketPath = path.join(directory, "monitor.unix");
        const program =
            "require('node:net').createServer().listen(process.argv[1], () => process.stdout.write('ready'))";
        const child = spawn(process.execPath, ["-e", program, socketPath]);
        const socket = new SftpMonitorSocket({ server: createServer(), socketPath });
        try {
            await new Promise<void>((resolve, reject) => {
                child.stdout.once("data", () => resolve());
                child.once("error", reject);
            });
            child.kill("SIGKILL");
            await new Promise<void>((resolve) => child.once("exit", () => resolve()));
            await socket.listen();
            expect((await lstat(socketPath)).isSocket()).toBe(true);
        } finally {
            child.kill("SIGKILL");
            await socket.close();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it("does not remove an existing ordinary file", async () => {
        const directory = await mkdtemp(path.join(tmpdir(), "sftp-monitor-server-"));
        const socketPath = path.join(directory, "monitor.unix");
        const socket = new SftpMonitorSocket({ server: createServer(), socketPath });
        try {
            await writeFile(socketPath, "existing file");
            await expect(socket.listen()).rejects.toThrow("not a socket");
            expect(await readFile(socketPath, "utf8")).toBe("existing file");
        } finally {
            await socket.close();
            await rm(directory, { recursive: true, force: true });
        }
    });
});
