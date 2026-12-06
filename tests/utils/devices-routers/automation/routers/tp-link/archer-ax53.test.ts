import { afterEach, describe, expect, it, vi } from "vitest";
import puppeteer, { type Browser } from "puppeteer-core";
import ArcherAX53Router from "../../../../../../src/utils/devices-routers/automation/routers/tp-link/archer-ax53.js";

const LOGGER = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../../../../../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => LOGGER } }));
vi.mock("../../../../../../src/config/environment.js", () => ({ default: { chromePath: "/usr/bin/chromium" } }));

afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe("ArcherAX53Router", () => {
    it.each([
        { removed: true, closed: true },
        { removed: true, closed: false },
        { removed: false, closed: true }
    ])(
        "reports the delete result after checking the router table (removed: $removed, browser closed: $closed)",
        async ({ removed, closed }) => {
            const login = { click: vi.fn() };
            const logout = { evaluate: vi.fn().mockResolvedValue(false) };
            const deleteButton = { click: vi.fn() };
            const confirmation = { click: vi.fn() };
            const row = {
                innerText: "AA-BB-CC-DD-EE-01",
                cells: [{}, {}, { textContent: "aa:bb:cc:dd:ee:01" }],
                $: vi.fn().mockResolvedValue(deleteButton)
            };
            const rows = [row];
            const card = { querySelectorAll: vi.fn(() => rows) };
            vi.stubGlobal("document", {
                querySelector: vi
                    .fn()
                    .mockReturnValueOnce(null)
                    .mockReturnValue({ closest: () => card })
            });
            const timeout = new Error("Router table still contains the MAC");
            const page = {
                goto: vi.fn(),
                waitForSelector: vi
                    .fn()
                    .mockResolvedValueOnce({})
                    .mockResolvedValueOnce(login)
                    .mockResolvedValueOnce(row)
                    .mockResolvedValueOnce(confirmation),
                waitForFunction: vi
                    .fn()
                    .mockResolvedValueOnce({ asElement: () => ({ toElement: async () => logout }) })
                    .mockImplementationOnce(async (read, _options, ...args) => {
                        expect(confirmation.click).toHaveBeenCalledOnce();
                        expect(read(...args)).toBe(false);
                        expect(read(...args)).toBe(false);
                        if (!removed) {
                            throw timeout;
                        }

                        rows.pop();
                        expect(read(...args)).toBe(true);
                    }),
                click: vi.fn(),
                keyboard: { press: vi.fn() },
                type: vi.fn(),
                $$: vi.fn().mockResolvedValue([row]),
                evaluate: vi.fn((read, element) => (element ? read(element) : undefined))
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
            await expect(router.deleteAllow({ key: null, mac: "AA:BB:CC:DD:EE:01" })).resolves.toBe(removed && closed);
            expect(confirmation.click).toHaveBeenCalledOnce();
            expect(page.waitForFunction).toHaveBeenCalledTimes(2);
            expect(browser.close).toHaveBeenCalledOnce();
            if (!removed) {
                expect(LOGGER.warn).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ message: "Router automation failed", error: timeout })
                );
            }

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
