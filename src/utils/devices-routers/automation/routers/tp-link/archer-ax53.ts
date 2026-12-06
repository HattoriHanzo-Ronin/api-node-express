import type { Browser, Page } from "puppeteer-core";
import AbstractRouter from "../abstract-router.js";
import LOG_EVENT from "../../../../../config/log-events.js";
import Logger from "../../../../logger/logger.js";
import {
    AddAllowParams,
    DeleteAllowParams,
    GeneratedKeysParams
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
                await this.waitForWhitelistEntry({ page, mac, present: true });
            }
        });
    }

    async deleteAllow({ mac }: DeleteAllowParams) {
        return this.executeAutomation({
            mac,
            operation: "delete",
            execute: async () => {
                mac = mac.replaceAll(":", "-");
                const page = await this.openAccessControl();
                await page.waitForSelector("tr.su-table__row");
                const rows = await page.$$("tr.su-table__row");
                for (const row of rows) {
                    const rowText = await page.evaluate((el) => el.innerText, row);
                    if (!rowText.includes(mac)) {
                        continue;
                    }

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
                    await this.waitForWhitelistEntry({ page, mac, present: false });
                    return;
                }
                throw new Error("Router device was not found in the whitelist");
            }
        });
    }

    private async waitForWhitelistEntry({
        page,
        mac,
        present
    }: {
        page: Page;
        mac: DeleteAllowParams["mac"];
        present: boolean;
    }): Promise<void> {
        await page.waitForFunction(
            (selector, expectedMac, present) => {
                const card = document.querySelector(selector)?.closest(".su-card");
                if (!card) {
                    return false;
                }

                const found = Array.from(card.querySelectorAll<HTMLTableRowElement>("tr.su-table__row")).some(
                    ({ cells }) => cells[2]?.textContent?.trim().toUpperCase().replaceAll(":", "-") === expectedMac
                );
                return found === present;
            },
            {},
            ArcherAX53Router.WHITELIST_ADD_BUTTON,
            mac.toUpperCase(),
            present
        );
    }

    private async executeAutomation({
        mac,
        operation,
        execute
    }: {
        mac: string;
        operation: "add" | "delete";
        execute: () => Promise<void>;
    }): Promise<boolean> {
        let succeeded = false;
        try {
            await execute();
            succeeded = true;
        } catch (error) {
            const { id, admin_pass, ip } = this.getRouter();
            ArcherAX53Router.LOGGER.warn({
                event: LOG_EVENT.routerAutomationError,
                message: "Router automation failed",
                context: `Router: ${id}\nDevice MAC: ${mac}\nOperation: ${operation}`,
                error,
                redact: [admin_pass, ip]
            });
        } finally {
            const closed = await this.closePuppeteerBrowser(this.browser);
            this.browser = undefined;
            succeeded = closed && succeeded;
        }
        return succeeded;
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
