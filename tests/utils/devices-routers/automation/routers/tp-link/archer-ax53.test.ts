import { afterEach, describe, expect, it, vi } from "vitest";
import puppeteer, { type Browser } from "puppeteer-core";
import ArcherAX53Router from "../../../../../../src/utils/devices-routers/automation/routers/tp-link/archer-ax53.js";

const LOGGER = vi.hoisted(() => ({ warn: vi.fn() }));
const ROUTER = {
    id: "router-1",
    name: "Router",
    model: "TP-Link Archer AX53",
    ip: "192.168.1.1",
    admin_pass: "secret"
};

vi.mock("../../../../../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => LOGGER } }));
vi.mock("../../../../../../src/config/environment.js", () => ({ default: { chromePath: "/usr/bin/chromium" } }));

afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

function mockWhitelistRow(name: string, mac: string) {
    const cells = [{}, { textContent: name }, { textContent: mac }];
    return { cells, evaluate: vi.fn(async (read) => read({ cells })), $: vi.fn() };
}

function mockAccessControl(rows: ReturnType<typeof mockWhitelistRow>[]) {
    const login = { click: vi.fn() };
    const logout = { evaluate: vi.fn().mockResolvedValue(false) };
    const table = {
        $$: vi.fn(async () => rows),
        getAttribute: vi.fn(),
        querySelector: vi.fn((selector: string) => (selector === ".su-table__empty" && rows.length === 0 ? {} : null)),
        querySelectorAll: vi.fn(() => rows)
    };
    const findCard = vi.fn().mockReturnValue({ closest: () => ({ querySelector: () => table }) });
    vi.stubGlobal("document", { querySelector: findCard });

    const page = {
        goto: vi.fn(),
        waitForSelector: vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce(login),
        waitForFunction: vi.fn().mockResolvedValueOnce({ asElement: () => ({ toElement: async () => logout }) }),
        click: vi.fn(),
        keyboard: { press: vi.fn() },
        type: vi.fn(),
        evaluate: vi.fn()
    };
    const browser = { newPage: vi.fn().mockResolvedValue(page), close: vi.fn() };
    vi.spyOn(puppeteer, "launch").mockResolvedValue(browser as unknown as Browser);
    const tableResult = { asElement: () => ({ toElement: async () => table }) };
    return { browser, page, findCard, table, tableResult, router: new ArcherAX53Router({ router: ROUTER }) };
}

describe("ArcherAX53Router", () => {
    it("lists normalized entries after the router finishes loading the table", async () => {
        const rows: ReturnType<typeof mockWhitelistRow>[] = [];
        const { page, router, table, tableResult } = mockAccessControl(rows);
        page.waitForFunction.mockImplementationOnce(async (read, _options, ...args) => {
            expect(read(...args)).toBeUndefined();

            rows.push(
                mockWhitelistRow(" Laptop ", "aa-bb-cc-dd-ee-01"),
                mockWhitelistRow("Phone", "aa:bb:cc:dd:ee:02")
            );
            expect(read(...args)).toBe(table);
            return tableResult;
        });

        await expect(router.list()).resolves.toEqual([
            { key: null, name: "Laptop", mac: "AA:BB:CC:DD:EE:01" },
            { key: null, name: "Phone", mac: "AA:BB:CC:DD:EE:02" }
        ]);
    });

    it("returns an empty whitelist once the empty table is ready", async () => {
        const now = vi.spyOn(Date, "now").mockReturnValue(0);
        const { page, router, table, tableResult } = mockAccessControl([]);
        page.waitForFunction.mockImplementationOnce(async (read, _options, ...args) => {
            expect(read(...args)).toBeUndefined();

            now.mockReturnValue(args[2]);
            table.getAttribute.mockReturnValueOnce("true");
            expect(read(...args)).toBeUndefined();
            expect(read(...args)).toBe(table);
            return tableResult;
        });

        await expect(router.list()).resolves.toEqual([]);
    });

    it("waits for the add form to close before confirming the MAC and closing the browser", async () => {
        const mac = "AA:BB:CC:DD:EE:01";
        const rows = [mockWhitelistRow("Other Device", "AA:BB:CC:DD:EE:02")];
        const { browser, page, router, table, tableResult } = mockAccessControl(rows);
        const field = { click: vi.fn(), type: vi.fn() };
        const submit = { click: vi.fn() };
        const dialog = {
            waitForSelector: vi.fn((selector: string) => {
                return Promise.resolve(selector.startsWith(".su-dialog-footer") ? submit : field);
            })
        };
        const formClosed = Promise.withResolvers<null>();
        page.waitForSelector
            .mockResolvedValueOnce({ click: vi.fn() })
            .mockResolvedValueOnce(dialog)
            .mockReturnValueOnce(formClosed.promise);
        page.waitForFunction.mockImplementationOnce(async (read, _options, ...args) => {
            expect(read(...args)).toBeUndefined();

            rows.push(mockWhitelistRow("Device", mac));
            expect(read(...args)).toBe(table);
            return tableResult;
        });

        const addition = router.addAllow({ key: null, mac, name: "Device" });
        await vi.waitFor(() => {
            expect(page.waitForSelector).toHaveBeenLastCalledWith(expect.stringContaining(".su-dialog"), {
                hidden: true
            });
        });
        expect(submit.click).toHaveBeenCalledOnce();
        expect(page.waitForFunction).toHaveBeenCalledOnce();
        expect(browser.close).not.toHaveBeenCalled();

        formClosed.resolve(null);
        await expect(addition).resolves.toBe(true);
        expect(page.waitForFunction).toHaveBeenCalledTimes(2);
        expect(browser.newPage).toHaveBeenCalledOnce();
        expect(browser.close).toHaveBeenCalledOnce();
    });

    it.each([
        { removed: true, closed: true },
        { removed: true, closed: false },
        { removed: false, closed: true }
    ])(
        "reports the delete result after checking the router table (removed: $removed, browser closed: $closed)",
        async ({ removed, closed }) => {
            const row = mockWhitelistRow("Device", "aa:bb:cc:dd:ee:01");
            const rows = [row];
            const { browser, page, findCard, router, table, tableResult } = mockAccessControl(rows);
            const confirmation = { click: vi.fn() };
            const timeout = new Error("Router table still contains the MAC");
            row.$.mockResolvedValue({ click: vi.fn() });
            findCard.mockReturnValueOnce(null);
            page.waitForSelector.mockResolvedValueOnce(confirmation);
            page.waitForFunction
                .mockImplementationOnce(async (read, _options, ...args) => {
                    expect(read(...args)).toBeUndefined();
                    expect(read(...args)).toBe(table);
                    return tableResult;
                })
                .mockImplementationOnce(async (read, _options, ...args) => {
                    expect(confirmation.click).toHaveBeenCalledOnce();
                    expect(read(...args)).toBeUndefined();
                    if (!removed) {
                        throw timeout;
                    }

                    rows.pop();
                    expect(read(...args)).toBeUndefined();
                    vi.spyOn(Date, "now").mockReturnValue(args[2]);
                    expect(read(...args)).toBe(table);
                    return tableResult;
                });
            const cleanupError = new Error("Browser close failed");
            if (closed) {
                browser.close.mockResolvedValue(undefined);
            } else {
                browser.close.mockRejectedValue(cleanupError);
            }

            await expect(router.deleteAllow({ key: null, mac: "AA:BB:CC:DD:EE:01" })).resolves.toBe(removed && closed);
            expect(confirmation.click).toHaveBeenCalledOnce();
            expect(page.waitForFunction).toHaveBeenCalledTimes(3);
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
