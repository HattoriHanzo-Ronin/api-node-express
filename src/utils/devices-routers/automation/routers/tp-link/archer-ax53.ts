import type { Browser, ElementHandle, Page } from "puppeteer-core";
import AbstractRouter from "../abstract-router.js";
import LOG_EVENT from "../../../../../config/log-events.js";
import Logger from "../../../../logger/logger.js";
import type {
    AddAllowParams,
    DeleteAllowParams,
    GeneratedKeysParams,
    RouterWhitelistEntry
} from "../../../../../types/utils/router-automation.js";

/**
 * TP-Link Archer AX53 router implementation
 *
 * @author HattoriHanzo-Ronin
 */
export default class ArcherAX53Router extends AbstractRouter {
    private static readonly LOGGER = Logger.getLogger(ArcherAX53Router);
    private static readonly WHITELIST_ADD_BUTTON =
        '[class~="my-[8px]"][class~="mt-[30px]"] > button.su-flat-button:has(> .su-flat-button__text)';

    private browser: Browser | undefined;

    getCapabilities() {
        return {
            addAllow: true,
            deleteAllow: true
        };
    }

    generateKey(params: GeneratedKeysParams) {
        void params;
        return null;
    }

    async list() {
        return this.executeAutomation({
            operation: "list",
            execute: async () => {
                const page = await this.openAccessControl();
                const rows = await this.readWhitelist({ page });
                return rows.map(({ entry }) => entry);
            }
        });
    }

    async addAllow({ name, mac }: AddAllowParams) {
        return this.executeAutomation({
            mac,
            operation: "add",
            execute: async () => {
                mac = mac.replaceAll(":", "-");
                const page = await this.openAccessControl();
                const addButton = await page.waitForSelector(`${ArcherAX53Router.WHITELIST_ADD_BUTTON}:enabled`, {
                    visible: true
                });
                if (!addButton) {
                    throw new Error("Router add button was not found");
                }

                await addButton.click();
                const MANUAL_RADIO = 'input[type="radio"][id$="-input"]';
                const ADD_DIALOG = `.su-dialog[role="dialog"]:has(${MANUAL_RADIO})`;
                const dialog = await page.waitForSelector(ADD_DIALOG, { visible: true });
                const manualOption = await dialog?.waitForSelector(`label.su-radio:has(${MANUAL_RADIO})`, {
                    visible: true
                });
                if (!dialog || !manualOption) {
                    throw new Error("Router manual add option was not found");
                }

                await manualOption.click();
                const nameInput = await dialog.waitForSelector('input.su-input__content[type="text"]', {
                    visible: true
                });
                if (!nameInput) {
                    throw new Error("Router device name input was not found");
                }

                await nameInput.click({ count: 3 });
                await nameInput.type(name);
                for (const [index, part] of mac.split("-").entries()) {
                    const macInput = await dialog.waitForSelector(
                        `input.su-mac-input__partition[id$="-input-${index + 1}"]`,
                        {
                            visible: true
                        }
                    );
                    if (!macInput) {
                        throw new Error("Router device MAC input was not found");
                    }

                    await macInput.click();
                    await macInput.type(part);
                }

                const submit = await dialog.waitForSelector(".su-dialog-footer button.su-button-primary:enabled", {
                    visible: true
                });
                if (!submit) {
                    throw new Error("Router add confirmation was not found");
                }

                await submit.click();
                await page.waitForSelector(ADD_DIALOG, { hidden: true });
                await this.waitForWhitelistTable({ page, target: { mac, present: true } });
            }
        });
    }

    async deleteAllow({ mac }: DeleteAllowParams) {
        return this.executeAutomation({
            mac,
            operation: "delete",
            execute: async () => {
                const page = await this.openAccessControl();
                const rows = await this.readWhitelist({ page });
                const expectedMac = mac.replaceAll("-", ":").toUpperCase();
                const device = rows.find(({ entry }) => entry.mac === expectedMac);
                if (!device) {
                    throw new Error("Router device was not found in the whitelist");
                }

                const { row } = device;
                const deleteButton = await row.$(".su-table__modify button:enabled");
                if (!deleteButton) {
                    throw new Error("Router delete button was not found");
                }

                await deleteButton.click();
                const confirmation = await page.waitForSelector(
                    '[role="dialog"] :is(.su-modal-footer, .su-dialog-footer) button.su-button-primary:enabled',
                    { visible: true }
                );
                if (!confirmation) {
                    throw new Error("Router delete confirmation was not found");
                }

                await confirmation.click();
                await this.waitForWhitelistTable({ page, target: { mac, present: false } });
            }
        });
    }

    private async readWhitelist({
        page
    }: {
        page: Page;
    }): Promise<{ row: ElementHandle<HTMLTableRowElement>; entry: RouterWhitelistEntry }[]> {
        const table = await this.waitForWhitelistTable({ page });
        const rows = await table.$$("tr.su-table__row");
        return Promise.all(
            rows.map(async (row) => {
                const entry = await row.evaluate(({ cells }) => {
                    const name = cells[1]?.textContent?.trim();
                    const mac = cells[2]?.textContent?.trim();
                    if (name === undefined || !mac) {
                        throw new Error("Router returned an invalid whitelist row");
                    }

                    return { key: null, name, mac: mac.replaceAll("-", ":").toUpperCase() };
                });
                return { row, entry };
            })
        );
    }

    private async waitForWhitelistTable({
        page,
        target
    }: {
        page: Page;
        target?: { mac: RouterWhitelistEntry["mac"]; present: boolean };
    }): Promise<ElementHandle<HTMLDivElement>> {
        const EMPTY_TABLE_READY_AT = Date.now() + 5000;
        const result = await page.waitForFunction(
            (selector, target, emptyTableReadyAt) => {
                const card = document.querySelector(selector)?.closest(".su-card");
                const table = card?.querySelector<HTMLElement>(".su-table.has-mobile > .su-table__main");
                if (!table || table.getAttribute("aria-busy") === "true") {
                    return undefined;
                }

                const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>("tr.su-table__row"));
                if (!rows.length && (Date.now() < emptyTableReadyAt || !table.querySelector(".su-table__empty"))) {
                    return undefined;
                }

                if (!target) {
                    return table;
                }

                const found = rows.some(({ cells }) => {
                    return cells[2]?.textContent?.trim().toUpperCase().replaceAll("-", ":") === target.mac;
                });
                return found === target.present ? table : undefined;
            },
            {},
            ArcherAX53Router.WHITELIST_ADD_BUTTON,
            target && { mac: target.mac.replaceAll("-", ":").toUpperCase(), present: target.present },
            EMPTY_TABLE_READY_AT
        );
        const table = result.asElement();
        if (!table) {
            throw new Error("Router whitelist table was not found");
        }

        return table.toElement("div");
    }

    private async executeAutomation(params: {
        operation: "list";
        execute: () => Promise<RouterWhitelistEntry[]>;
    }): Promise<RouterWhitelistEntry[] | null>;
    private async executeAutomation(params: {
        mac: RouterWhitelistEntry["mac"];
        operation: "add" | "delete";
        execute: () => Promise<void>;
    }): Promise<boolean>;
    private async executeAutomation(
        params:
            | { operation: "list"; execute: () => Promise<RouterWhitelistEntry[]> }
            | { mac: RouterWhitelistEntry["mac"]; operation: "add" | "delete"; execute: () => Promise<void> }
    ): Promise<RouterWhitelistEntry[] | boolean | null> {
        const { operation, execute } = params;
        const failure = operation === "list" ? null : false;
        let result: RouterWhitelistEntry[] | boolean | null = failure;
        try {
            result = (await execute()) ?? true;
        } catch (error) {
            const { id, admin_pass, ip } = this.getRouter();
            const device = "mac" in params ? `\nDevice MAC: ${params.mac}` : "";
            ArcherAX53Router.LOGGER.warn({
                event: LOG_EVENT.routerAutomationError,
                message: "Router automation failed",
                context: `Router: ${id}${device}\nOperation: ${operation}`,
                error,
                redact: [admin_pass, ip]
            });
        } finally {
            const closed = await this.closePuppeteerBrowser(this.browser);
            this.browser = undefined;
            if (!closed) {
                result = failure;
            }
        }

        return result;
    }

    private async openAccessControl(): Promise<Page> {
        this.browser = await this.getPuppeteerBrowser();
        const page = await this.browser.newPage();
        await page.goto(this.getUrl(), {
            waitUntil: "networkidle2",
            timeout: 30000
        });
        const PASSWORD_SELECTOR = 'input[data-cy="localPassword"]';
        await page.waitForSelector(PASSWORD_SELECTOR, {
            visible: true,
            timeout: 15000
        });
        await page.click(PASSWORD_SELECTOR, {
            count: 3
        });
        await page.keyboard.press("Backspace");
        await page.type(PASSWORD_SELECTOR, this.getRouter().admin_pass, {
            delay: 50
        });
        const loginButton = await page.waitForSelector('button[data-cy="loginBtn"]', { visible: true });
        if (!loginButton) {
            throw new Error("Router login button was not found");
        }

        await loginButton.click();
        await this.waitForLogin({ page });
        await page.evaluate(() => {
            window.location.hash = "/accessControl";
        });
        return page;
    }

    private async waitForLogin({ page }: { page: Page }): Promise<void> {
        const LOGOUT_SELECTOR = 'button[data-cy="topLogOutBtn"]';
        const TAKEOVER_SELECTOR =
            '.su-modal[role="dialog"][aria-modal="true"] > .su-modal-content' +
            " > .su-modal-content-wrapper:not(:empty):not(:has(> *)) + .su-modal-footer" +
            " > button.su-button-default:first-child + button.su-button-primary:last-child:enabled";
        const loginOutcome = await page.waitForFunction(
            (selector) => {
                return Array.from(document.querySelectorAll<HTMLButtonElement>(selector)).find((button) => {
                    return button.getClientRects().length > 0 && getComputedStyle(button).visibility === "visible";
                });
            },
            {},
            `${LOGOUT_SELECTOR}, ${TAKEOVER_SELECTOR}`
        );
        const outcomeElement = loginOutcome.asElement();
        if (!outcomeElement) {
            throw new Error("Router login outcome button was not found");
        }

        const outcomeButton = await outcomeElement.toElement("button");
        if (await outcomeButton.evaluate((element, selector) => element.matches(selector), TAKEOVER_SELECTOR)) {
            await outcomeButton.click();
            await page.waitForSelector(LOGOUT_SELECTOR, { visible: true });
        }
    }
}
