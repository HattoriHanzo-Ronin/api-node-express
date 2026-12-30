import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ readFile: vi.fn(), info: vi.fn(), warn: vi.fn() }));
vi.mock("node:fs/promises", () => ({ readFile: mocks.readFile }));
vi.mock("../../../src/utils/logger/logger.js", () => ({
    default: { getLogger: () => ({ info: mocks.info, warn: mocks.warn }) }
}));

import ResourceMonitor from "../../../src/utils/monitor/resource-monitor.js";

describe("ResourceMonitor", () => {
    let usage: number;
    let memory: number;
    let sessions: number;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 0, 1, 22, 59, 40));
        usage = 0;
        memory = 200;
        sessions = 1;
        mocks.readFile.mockImplementation(async (file: string) => {
            if (file.endsWith("cpu.stat")) {
                return `usage_usec ${usage}`;
            }

            if (file.endsWith("cpu.max")) {
                return "100000 100000";
            }

            if (file.endsWith("memory.current")) {
                return `${memory}`;
            }

            if (file.endsWith("memory.max")) {
                return "1000";
            }
            throw new Error("Unknown file");
        });
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.useRealTimers();
    });

    it("preserves both cgroup failures in a single warning while resource reads are unavailable", async () => {
        const primary = Object.assign(new Error("cgroup v2 permission denied"), { code: "EACCES" });
        const legacy = Object.assign(new Error("cgroup v1 is unavailable"), { code: "ENOENT" });
        mocks.readFile.mockImplementation(async (file: string) => {
            throw file.endsWith("cpu.stat") ? primary : legacy;
        });
        const monitor = new ResourceMonitor({ reportHour: 23, activeSessions: () => sessions });
        monitor.start();
        await vi.advanceTimersByTimeAsync(3000);
        expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                event: "router.resources.unavailable",
                error: expect.objectContaining({ cause: { v2: primary, v1: legacy } })
            })
        );
        await monitor.stop();
    });

    it("does not warn when cgroup v1 is available after the v2 read fails", async () => {
        const files: Record<string, string> = {
            "/sys/fs/cgroup/cpuacct/cpuacct.usage": "0",
            "/sys/fs/cgroup/cpu/cpu.cfs_quota_us": "100000",
            "/sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000",
            "/sys/fs/cgroup/memory/memory.usage_in_bytes": "200",
            "/sys/fs/cgroup/memory/memory.limit_in_bytes": "1000"
        };
        mocks.readFile.mockImplementation(async (file: string) => {
            if (files[file] !== undefined) {
                return files[file];
            }

            throw Object.assign(new Error("No cgroup v2 file"), { code: "ENOENT" });
        });
        const monitor = new ResourceMonitor({ reportHour: 23, activeSessions: () => sessions });
        monitor.start();
        await vi.advanceTimersByTimeAsync(1001);
        await monitor.stop();
        expect(mocks.warn).not.toHaveBeenCalled();
        expect(mocks.info).toHaveBeenCalledWith(
            expect.objectContaining({ context: expect.stringContaining("Memory peak: 20%") })
        );
    });

    it("reports separate container peaks with the sessions active at each peak", async () => {
        const monitor = new ResourceMonitor({ reportHour: 23, activeSessions: () => sessions });
        monitor.start();
        await vi.advanceTimersByTimeAsync(1);
        usage = 500_000;
        memory = 800;
        sessions = 2;
        await vi.advanceTimersByTimeAsync(10_000);
        usage = 700_000;
        memory = 400;
        sessions = 3;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mocks.info).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "router.resources.peak",
                context: expect.stringMatching(
                    /Reason: scheduled\nCPU peak: 50% \(sessions: 2, at: .*\)\nCPU limit reached: false\nMemory peak: 80% \(sessions: 2, at:/s
                )
            })
        );
        await monitor.stop();
    });

    it("reports available measurements when the service stops before the scheduled hour", async () => {
        const monitor = new ResourceMonitor({ reportHour: 23, activeSessions: () => sessions });
        monitor.start();
        await vi.advanceTimersByTimeAsync(1);
        await monitor.stop();
        expect(mocks.info).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "router.resources.peak",
                context: expect.stringContaining("Reason: shutdown")
            })
        );
    });

    it("ignores peaks sampled without active sessions", async () => {
        sessions = 0;
        memory = 950;
        const monitor = new ResourceMonitor({ reportHour: 23, activeSessions: () => sessions });
        monitor.start();
        await vi.advanceTimersByTimeAsync(1);
        usage = 900_000;
        await vi.advanceTimersByTimeAsync(10_000);
        sessions = 1;
        memory = 300;
        usage = 1_000_000;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mocks.info).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "router.resources.peak",
                context: expect.stringMatching(/CPU peak: 0% \(sessions: 1,.*Memory peak: 30% \(sessions: 1/s)
            })
        );
        await monitor.stop();
    });

    it("does not report a peak if there were no active sessions", async () => {
        sessions = 0;
        const monitor = new ResourceMonitor({ reportHour: 23, activeSessions: () => sessions });
        monitor.start();
        await vi.advanceTimersByTimeAsync(20_001);
        await monitor.stop();
        expect(mocks.info).not.toHaveBeenCalled();
    });

    it("stops reading resources after the last session closes and resumes for a new session", async () => {
        const monitor = new ResourceMonitor({ reportHour: 23, activeSessions: () => sessions });
        monitor.start();
        await vi.advanceTimersByTimeAsync(1001);
        sessions = 0;
        monitor.pause();
        const reads = mocks.readFile.mock.calls.length;
        await vi.advanceTimersByTimeAsync(5000);
        expect(mocks.readFile).toHaveBeenCalledTimes(reads);
        sessions = 1;
        monitor.start();
        await vi.advanceTimersByTimeAsync(1);
        expect(mocks.readFile.mock.calls.length).toBeGreaterThan(reads);
        await monitor.stop();
    });
    it("ignores a sample that finishes after sampling is paused", async () => {
        const sample = Promise.withResolvers<string>();
        mocks.readFile.mockReturnValue(sample.promise);
        const monitor = new ResourceMonitor({ reportHour: 23, activeSessions: () => sessions });
        monitor.start();
        await vi.advanceTimersByTimeAsync(1);
        sessions = 0;
        monitor.pause();
        sample.resolve("1000");
        await monitor.stop();
        expect(mocks.info).not.toHaveBeenCalled();
        expect(mocks.warn).not.toHaveBeenCalled();
    });

    it("does not rearm the scheduled report when shutdown overlaps its sample", async () => {
        const monitor = new ResourceMonitor({ reportHour: 23, activeSessions: () => sessions });
        monitor.start();
        await vi.advanceTimersByTimeAsync(1);
        const sample = Promise.withResolvers<string>();
        mocks.readFile.mockReturnValue(sample.promise);
        await vi.advanceTimersByTimeAsync(20_000);
        const stopping = monitor.stop();
        sample.resolve("1000");
        await stopping;
        const reads = mocks.readFile.mock.calls.length;
        await vi.advanceTimersByTimeAsync(86_400_000);
        expect(mocks.readFile).toHaveBeenCalledTimes(reads);
        expect(mocks.info).toHaveBeenCalledOnce();
        expect(mocks.info).toHaveBeenCalledWith(
            expect.objectContaining({ context: expect.stringContaining("Reason: shutdown") })
        );
    });
});
