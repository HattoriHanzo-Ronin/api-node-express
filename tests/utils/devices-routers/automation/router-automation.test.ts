import axios from "axios";
import puppeteer, { type Browser } from "puppeteer-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import RouterAutomation from "../../../../src/utils/devices-routers/automation/impl/router-automation-manager.js";
import TLWDR5620GigabitEditionRouter from "../../../../src/utils/devices-routers/automation/routers/tp-link/tl-wdr5620-gigabit-edition.js";
import ArcherAX53Router from "../../../../src/utils/devices-routers/automation/routers/tp-link/archer-ax53.js";

const logger = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../../../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => logger } }));

vi.mock("../../../../src/config/environment.js", () => ({ default: { chromePath: "/usr/bin/chromium" } }));

afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

describe("RouterAutomation", () => {
    it("records the browser cleanup failure separately from the router operation failure", async () => {
        const router = new ArcherAX53Router({
            router: {
                id: "router-1",
                name: "Router",
                model: "TP-Link Archer AX53",
                ip: "192.168.1.1",
                admin_pass: "secret"
            }
        });
        const operationError = new Error("Operation failed");
        const cleanupError = new Error("Browser close failed");
        vi.spyOn(puppeteer, "launch").mockResolvedValueOnce({
            newPage: vi.fn().mockRejectedValue(operationError),
            close: vi.fn().mockRejectedValue(cleanupError)
        } as unknown as Browser);
        await expect(router.deleteAllow({ key: null, mac: "AA:BB:CC:DD:EE:01" })).resolves.toBe(false);
        expect(logger.warn).toHaveBeenCalledTimes(2);
        expect(logger.warn).toHaveBeenNthCalledWith(1, expect.objectContaining({ error: operationError }));
        expect(logger.warn).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                message: "Router browser cleanup failed",
                context: "Router: router-1",
                error: cleanupError,
                redact: ["secret", "192.168.1.1"]
            })
        );
    });

    it.each([false, true])("deletes only the selected Archer entry with session takeover: %s", async (takeover) => {
        const login = { click: vi.fn().mockResolvedValue(undefined) };
        const loginOutcome = { evaluate: vi.fn().mockResolvedValue(takeover), click: vi.fn() };
        const deleteButton = { click: vi.fn() };
        const confirmButton = { click: vi.fn() };
        const otherRow = {
            evaluate: vi.fn().mockResolvedValue({ mac: "AA:BB:CC:DD:EE:02" }),
            $: vi.fn()
        };
        const selectedRow = {
            evaluate: vi.fn().mockResolvedValue({ mac: "AA:BB:CC:DD:EE:01" }),
            $: vi.fn().mockResolvedValue(deleteButton)
        };
        const table = { $$: vi.fn().mockResolvedValue([otherRow, selectedRow]) };
        const waitForSelector = vi
            .fn()
            .mockResolvedValueOnce({})
            .mockResolvedValueOnce(login)
            .mockImplementation(async (selector: string) => {
                return selector.includes("su-button-primary") ? confirmButton : {};
            });
        const page = {
            goto: vi.fn(),
            waitForSelector,
            waitForFunction: vi
                .fn()
                .mockResolvedValueOnce({ asElement: () => ({ toElement: async () => loginOutcome }) })
                .mockResolvedValue({ asElement: () => ({ toElement: async () => table }) }),
            click: vi.fn(),
            keyboard: { press: vi.fn() },
            type: vi.fn(),
            evaluate: vi.fn((read, element) => (element ? read(element) : undefined))
        };
        vi.spyOn(puppeteer, "launch").mockResolvedValueOnce({
            newPage: vi.fn().mockResolvedValue(page),
            close: vi.fn()
        } as unknown as Browser);
        const router = new ArcherAX53Router({
            router: {
                id: "router-1",
                name: "Router",
                model: "TP-Link Archer AX53",
                ip: "192.168.1.1",
                admin_pass: "secret"
            }
        });

        await expect(router.deleteAllow({ key: null, mac: "AA:BB:CC:DD:EE:01" })).resolves.toBe(true);
        expect(waitForSelector).toHaveBeenNthCalledWith(
            1,
            'input[data-cy="localPassword"]',
            expect.objectContaining({ visible: true })
        );
        expect(waitForSelector).toHaveBeenNthCalledWith(2, 'button[data-cy="loginBtn"]', { visible: true });
        expect(login.click).toHaveBeenCalledOnce();
        expect(loginOutcome.click).toHaveBeenCalledTimes(Number(takeover));
        if (takeover) {
            expect(waitForSelector).toHaveBeenNthCalledWith(3, 'button[data-cy="topLogOutBtn"]', { visible: true });
        }

        expect(otherRow.$).not.toHaveBeenCalled();
        expect(selectedRow.$).toHaveBeenCalledWith(".su-table__modify button:enabled");
        expect(deleteButton.click).toHaveBeenCalledOnce();
        expect(confirmButton.click).toHaveBeenCalledOnce();
    });

    it.each([["TP-Link TL-WDR5620 Gigabit Edition"], ["TP-Link Archer AX53"]])(
        "should create automation for %s",
        (model) => {
            const router = new RouterAutomation({
                router: { id: "router-1", name: "Router", model, ip: "192.168.1.1", admin_pass: "RouterPassword123!" }
            });

            expect(router.getCapabilities()).toEqual({ addAllow: true, deleteAllow: true });
        }
    );

    it.each([
        {
            raw: [
                { white_list_11: { mac: "bc-89-a6-2e-eb-c1", name: "AGONEY%20%7C%20A%E7%8C%ABg%E9%85%B6n%20%7C" } },
                { white_list_4: { mac: "d4-d7-cf-8d-b6-87", name: "100% local" } }
            ],
            expected: [
                { key: "white_list_11", mac: "BC:89:A6:2E:EB:C1", name: "AGONEY | A猫g酶n |" },
                { key: "white_list_4", mac: "D4:D7:CF:8D:B6:87", name: "100% local" }
            ]
        },
        { raw: [], expected: [] },
        { raw: [{}], expected: null },
        { raw: undefined, expected: null }
    ])("maps the TL-WDR5620 whitelist response with entries $raw", async ({ raw, expected }) => {
        const client = axios.create();
        const response = { error_code: 0, wlan_access: { white_list: raw } };
        const post = vi
            .spyOn(client, "post")
            .mockResolvedValueOnce({ data: { stok: "session" } })
            .mockResolvedValueOnce({ data: response });
        vi.spyOn(axios, "create").mockReturnValueOnce(client);
        const router = new RouterAutomation({
            router: {
                id: "router-1",
                name: "Router",
                model: "TP-Link TL-WDR5620 Gigabit Edition",
                ip: "192.168.1.1",
                admin_pass: "secret"
            }
        });

        const result = router.list();
        if (expected === null) {
            await expect(result).rejects.toMatchObject({ code: "ROUTER_LIST_FAILED" });
            expect(logger.warn).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    context: "Router: router-1\nOperation: list",
                    error: expect.objectContaining({ result: response })
                })
            );
        } else {
            await expect(result).resolves.toEqual(expected);
        }

        expect(post).toHaveBeenNthCalledWith(
            2,
            "http://192.168.1.1/stok=session/ds",
            { method: "do", wlan_access: { get_white_list: {} } },
            { headers: { "Content-Type": "application/json" } }
        );
    });

    it("records the router response and protects credentials when an operation is rejected", async () => {
        const client = axios.create();
        vi.spyOn(client, "post")
            .mockResolvedValueOnce({ data: { stok: "session" } })
            .mockResolvedValueOnce({ data: { error_code: 42, password: "secret" } });
        vi.spyOn(axios, "create").mockReturnValueOnce(client);
        const router = new TLWDR5620GigabitEditionRouter({
            router: {
                id: "router-1",
                name: "Router",
                model: "TP-Link TL-WDR5620 Gigabit Edition",
                ip: "192.168.1.1",
                admin_pass: "secret"
            }
        });
        await expect(router.deleteAllow({ key: "key-1", mac: "AA:BB:CC:DD:EE:01" })).resolves.toBe(false);
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "router.automation.error",
                message: "Router automation failed",
                context: "Router: router-1\nDevice MAC: AA:BB:CC:DD:EE:01\nKey: key-1\nOperation: delete",
                error: {
                    cause: expect.objectContaining({ message: expect.stringContaining("code 42") }),
                    result: { error_code: 42, password: "secret" }
                },
                redact: ["secret", "192.168.1.1", "session"],
                completeResult: true
            })
        );
    });

    it("transforms a rejected router operation into the API error used for rollback", async () => {
        vi.spyOn(TLWDR5620GigabitEditionRouter.prototype, "deleteAllow").mockResolvedValueOnce(false);
        const router = new RouterAutomation({
            router: {
                id: "router-1",
                name: "Router",
                model: "TP-Link TL-WDR5620 Gigabit Edition",
                ip: "192.168.1.1",
                admin_pass: "secret"
            }
        });
        await expect(router.delete({ key: "key-1", mac: "AA:BB:CC:DD:EE:01" })).rejects.toMatchObject({
            code: "ROUTER_DELETE_FAILED"
        });
    });

    it("records the router response when the HTTP request fails", async () => {
        const response = { error_code: 42, reason: "rejected" };
        const client = axios.create();
        vi.spyOn(client, "post")
            .mockResolvedValueOnce({ data: { stok: "session" } })
            .mockRejectedValueOnce(
                new axios.AxiosError("HTTP failure", undefined, undefined, undefined, {
                    data: response,
                    status: 500,
                    statusText: "Internal Server Error",
                    headers: {},
                    config: { headers: new axios.AxiosHeaders() }
                })
            );
        vi.spyOn(axios, "create").mockReturnValueOnce(client);
        const router = new TLWDR5620GigabitEditionRouter({
            router: {
                id: "router-1",
                name: "Router",
                model: "TP-Link TL-WDR5620 Gigabit Edition",
                ip: "192.168.1.1",
                admin_pass: "secret"
            }
        });
        await expect(router.deleteAllow({ key: "key-1", mac: "AA:BB:CC:DD:EE:01" })).resolves.toBe(false);
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({ error: expect.objectContaining({ result: response }) })
        );
    });

    it("should fail when no implementation is available", () => {
        expect(() => {
            return new RouterAutomation({
                router: {
                    id: "router-1",
                    name: "Router",
                    model: "Unknown",
                    ip: "192.168.1.1",
                    admin_pass: "RouterPassword123!"
                }
            });
        }).toThrow("Router no tiene implementación disponible");
        expect(logger.warn).toHaveBeenCalledWith({
            event: "router.operation.failed",
            message: "Router automation is unavailable",
            context: "Router: router-1\nModel: Unknown"
        });
    });
});
