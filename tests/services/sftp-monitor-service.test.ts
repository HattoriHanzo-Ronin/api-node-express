import { describe, expect, it, vi } from "vitest";
import DefaultSftpMonitorService from "../../src/services/impl/default-sftp-monitor-service.js";

const LOGGER = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => LOGGER } }));

const ENV = vi.hoisted(() => ({ sftpMonitorEventWindow: 25, sftpMonitorEventRetention: 100, sftpMonitorMaxEvents: 3 }));
vi.mock("../../src/config/environment.js", () => ({ default: ENV }));

const USER_ID = "47ddf3ae-a027-4c4a-8d63-a2894d8212e0";

describe("SFTP monitor service", () => {
    it("waits for the monitor to connect again after a disconnect", async () => {
        const service = new DefaultSftpMonitorService();
        const ready = vi.fn();
        const waiting = service.waitUntilReady().then(ready);
        await Promise.resolve();
        expect(ready).not.toHaveBeenCalled();
        service.setReady({ ready: true });
        await waiting;
        service.setReady({ ready: false });
        const next = service.waitUntilReady().then(ready);
        await Promise.resolve();
        expect(ready).toHaveBeenCalledTimes(1);
        service.setReady({ ready: true });
        await next;
        expect(ready).toHaveBeenCalledTimes(2);
    });

    it("cancels a readiness wait", async () => {
        const service = new DefaultSftpMonitorService();
        const controller = new AbortController();
        const error = new Error("Cancelled");
        const pending = service.waitUntilReady({ signal: controller.signal });
        controller.abort(error);
        await expect(pending).rejects.toBe(error);
        service.setReady({ ready: true });
        await expect(service.waitUntilReady()).resolves.toBeUndefined();
    });

    it("correlates delayed EXDEV by user and paths and consumes it once", async () => {
        const service = new DefaultSftpMonitorService();
        const timestamp = Date.now();
        const search = { userId: USER_ID, timestamp, error: "EXDEV" as const, origin: "a", destination: "b" };
        const pending = service.consume(search);
        service.receive({ message: JSON.stringify({ type: "error", ...search, origin: "other" }) });
        const event = { type: "error", ...search };
        service.receive({ message: JSON.stringify(event) });
        expect(await pending).toEqual(event);
        expect(await service.consume({ ...search, timestamp: timestamp - 2000 })).toBeUndefined();
    });

    it("ignores unreadable JSON and consumes a quota event only once", async () => {
        const service = new DefaultSftpMonitorService();
        const timestamp = Date.now() - 50;
        service.receive({ message: "not json" });
        expect(LOGGER.warn).toHaveBeenCalledWith(
            expect.objectContaining({ event: "sftp.monitor.message.invalid", error: expect.any(SyntaxError) })
        );
        const event = { type: "error", userId: USER_ID, timestamp, error: "EDQUOT" };
        service.receive({ message: JSON.stringify(event) });
        const search = { userId: USER_ID, timestamp, error: "EDQUOT" as const };
        expect(await service.consume(search)).toEqual(event);
        expect(await service.consume(search)).toBeUndefined();
    });

    it("stops waiting when the correlation window closes", async () => {
        vi.useFakeTimers();
        try {
            const service = new DefaultSftpMonitorService();
            const pending = service.consume({ userId: USER_ID, timestamp: Date.now(), error: "EDQUOT" });
            await vi.advanceTimersByTimeAsync(ENV.sftpMonitorEventWindow);
            expect(await pending).toBeUndefined();
        } finally {
            vi.useRealTimers();
        }
    });

    it("prioritizes an exact move event and correlates storage events without paths", async () => {
        const service = new DefaultSftpMonitorService();
        const timestamp = Date.now();
        const quota = { type: "error", userId: USER_ID, timestamp, error: "EDQUOT" };
        const crossDevice = {
            type: "error",
            userId: USER_ID,
            timestamp,
            error: "EXDEV",
            origin: "a",
            destination: "b"
        };
        service.receive({ message: JSON.stringify(quota) });
        service.receive({ message: JSON.stringify(crossDevice) });
        const { userId, origin, destination } = crossDevice;
        const move = { userId, timestamp, error: "EXDEV" as const, origin, destination, includeStorage: true };
        await expect(service.consume(move)).resolves.toEqual(crossDevice);
        await expect(service.consume(move)).resolves.toEqual(quota);

        const full = { ...quota, error: "ENOSPC" };
        service.receive({ message: JSON.stringify(full) });
        await expect(service.consume({ userId, timestamp, error: "storage" })).resolves.toEqual(full);
    });

    it("delivers one event to only one concurrent consumer", async () => {
        vi.useFakeTimers();
        try {
            const service = new DefaultSftpMonitorService();
            const timestamp = Date.now();
            const search = { userId: USER_ID, timestamp, error: "EDQUOT" as const };
            const first = service.consume(search);
            const second = service.consume(search);
            const event = { type: "error", ...search };
            service.receive({ message: JSON.stringify(event) });
            await vi.advanceTimersByTimeAsync(ENV.sftpMonitorEventWindow);
            expect(await Promise.all([first, second])).toEqual([event, undefined]);
        } finally {
            vi.useRealTimers();
        }
    });

    it("expires old events and limits unconsumed events", async () => {
        vi.useFakeTimers();
        try {
            const service = new DefaultSftpMonitorService();
            const timestamp = Date.now();
            const search = { userId: USER_ID, timestamp, error: "EXDEV" as const, destination: "target" };
            for (let index = 0; index <= ENV.sftpMonitorMaxEvents; index += 1) {
                service.receive({ message: JSON.stringify({ type: "error", ...search, origin: String(index) }) });
            }

            await vi.advanceTimersByTimeAsync(ENV.sftpMonitorEventWindow);
            expect(await service.consume({ ...search, origin: "0" })).toBeUndefined();
            expect(await service.consume({ ...search, origin: "1" })).toEqual({
                type: "error",
                ...search,
                origin: "1"
            });
            await vi.advanceTimersByTimeAsync(ENV.sftpMonitorEventRetention);
            expect(await service.consume({ ...search, origin: String(ENV.sftpMonitorMaxEvents) })).toBeUndefined();
        } finally {
            vi.useRealTimers();
        }
    });
});
