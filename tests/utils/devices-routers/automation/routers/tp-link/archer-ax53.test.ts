import { afterEach, describe, expect, it, vi } from "vitest";
import puppeteer, { type Browser } from "puppeteer-core";
import ArcherAX53Router from "../../../../../../src/utils/devices-routers/automation/routers/tp-link/archer-ax53.js";

const LOGGER = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../../../../../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => LOGGER } }));
vi.mock("../../../../../../src/config/environment.js", () => ({ default: { chromePath: "/usr/bin/chromium" } }));

afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.useRealTimers();
});

describe("ArcherAX53Router", () => {
    it.each([true, false])(
        "reports success only when the operation and browser cleanup succeed: %s",
        async (closed) => {
            vi.useFakeTimers();
            const page = {
                goto: vi.fn().mockResolvedValue(undefined),
                waitForSelector: vi.fn().mockResolvedValue(undefined),
                click: vi.fn().mockResolvedValue(undefined),
                keyboard: { press: vi.fn().mockResolvedValue(undefined) },
                type: vi.fn().mockResolvedValue(undefined),
                $: vi.fn().mockResolvedValue({ click: vi.fn().mockResolvedValue(undefined) }),
                $$: vi
                    .fn()
                    .mockResolvedValueOnce([{ $$: vi.fn().mockResolvedValue([{}]) }])
                    .mockResolvedValueOnce([{}]),
                waitForNavigation: vi.fn().mockResolvedValue(undefined),
                evaluate: vi
                    .fn()
                    .mockResolvedValueOnce(undefined)
                    .mockResolvedValueOnce("AA-BB-CC-DD-EE-01")
                    .mockResolvedValueOnce("fill-rule currentColor")
                    .mockResolvedValueOnce(undefined)
                    .mockResolvedValueOnce("OK")
                    .mockResolvedValueOnce(undefined)
            };
            const cleanupError = new Error("Browser close failed");
            const browser = { newPage: vi.fn().mockResolvedValue(page), close: vi.fn() };
            if (closed) {
                browser.close.mockResolvedValue(undefined);
            } else {
                browser.close.mockRejectedValue(cleanupError);
            }

            vi.spyOn(puppeteer, "launch").mockResolvedValue(browser as unknown as Browser);
            const router = new ArcherAX53Router({
                router: {
                    id: "router-1",
                    name: "Router",
                    model: "TP-Link Archer AX53",
                    ip: "192.168.1.1",
                    admin_pass: "secret"
                }
            });
            const result = router.deleteAllow({ key: null, mac: "AA:BB:CC:DD:EE:01" });
            await vi.runAllTimersAsync();
            await expect(result).resolves.toBe(closed);
            expect(browser.close).toHaveBeenCalledOnce();
            if (!closed) {
                expect(LOGGER.warn).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({
                        message: "Router browser cleanup failed",
                        context: "Router: router-1",
                        error: cleanupError
                    })
                );
            }
        }
    );
});
