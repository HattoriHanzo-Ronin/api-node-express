import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import DefaultLogsService from "../../src/services/impl/default-logs-service.js";

const DAY = "2026-12-10";
const RECORD = {
    timestamp: `${DAY}T00:00:00.000Z`,
    level: "info",
    service: "main-api",
    source: "Test",
    event: "first.event",
    message: "Test record"
};

describe("LogsService", () => {
    let directory: string;
    let logPath: string;
    let service: DefaultLogsService;

    beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), "log-events-"));
        await mkdir(join(directory, "2026-12"));
        logPath = join(directory, "2026-12", `${DAY}.log`);
        service = new DefaultLogsService({ logDirectory: directory, logServicesDirectory: directory });
    });

    afterEach(async () => {
        await rm(directory, { recursive: true, force: true });
    });

    it("checks the service version without parsing log contents", async () => {
        await writeFile(logPath, "Invalid JSON\n");
        await expect(service.getVersion({ service: "main-api" })).resolves.toMatch(/^[a-f0-9]{64}$/);
        await expect(service.listLogDates({ service: "main-api" })).rejects.toThrow("Invalid log JSON");
    });

    it("drops deleted dates and rebuilds their events when a log file is recreated", async () => {
        await writeFile(logPath, JSON.stringify(RECORD) + "\n");
        const initial = await service.listLogDates({ service: "main-api" });
        expect(initial.dates).toEqual([{ date: DAY, events: ["first.event"] }]);

        await rm(logPath);
        const empty = await service.listLogDates({ service: "main-api" });
        expect(empty.dates).toEqual([]);
        expect(empty.version).not.toBe(initial.version);

        await writeFile(logPath, JSON.stringify({ ...RECORD, event: "other.event" }) + "\n");
        const recreated = await service.listLogDates({ service: "main-api" });
        expect(recreated.dates).toEqual([{ date: DAY, events: ["other.event"] }]);
    });
});
