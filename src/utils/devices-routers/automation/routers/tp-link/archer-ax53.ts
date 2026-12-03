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
    private browser: Browser | undefined;

    /**
     * Retrieves supported router capabilities
     *
     * @returns Router capabilities
     */
    getCapabilities() {
        return {
            addAllow: true,
            deleteAllow: true
        };
    }

    /**
     * Generates a router whitelist key
     *
     * @param params.keys Current router whitelist keys
     * @returns Generated whitelist key
     */
    generateKey(params: GeneratedKeysParams) {
        void params;
        return null;
    }

    /**
     * Adds a device to the router whitelist
     *
     * @param params.key Router whitelist key
     * @param params.mac Device MAC address
     * @param params.name Device name
     * @returns Whether the operation succeeds
     */
    async addAllow({ name, mac }: AddAllowParams) {
        return this.executeAutomation({
            mac,
            operation: "add",
            execute: async () => {
                mac = mac.replaceAll(":", "-");
                const page = await this.openAccessControl();
                await this.delay({ ms: 5000 });
                const buttons = await page.$$('div[role="button"]');
                for (const button of buttons) {
                    const text = await page.evaluate((el) => el.textContent, button);
                    if (text?.includes("Añadir")) {
                        await page.evaluate((el) => el.click(), button);
                        break;
                    }
                }
                await page.waitForSelector("span");
                const spans = await page.$$("span");
                for (const span of spans) {
                    const text = await page.evaluate((el) => el.textContent, span);
                    if (text?.includes("Agregar manualmente")) {
                        await page.evaluate((el) => el.click(), span);
                        break;
                    }
                }
                await page.waitForSelector("input.su-input__content");
                const nameInput = await page.$("input.su-input__content");
                if (!nameInput) {
                    throw new Error("Router device name input was not found");
                }

                await nameInput.click({
                    count: 3
                });
                await nameInput.type(name);
                let macInputs = await page.$$("input.su-mac-input__partition");
                if (macInputs.length < 6) {
                    await this.delay({ ms: 3500 });
                    macInputs = await page.$$("input.su-mac-input__partition");
                }

                if (macInputs.length < 6) {
                    await page.waitForSelector("input.su-mac-input__partition");
                    macInputs = await page.$$("input.su-mac-input__partition");
                }

                const macParts = mac.split("-");
                for (let i = 0; i < 6; i++) {
                    await macInputs[i].click();
                    await macInputs[i].type(macParts[i]);
                }
                await this.confirmAction({ page, text: "AÑADIR" });
            }
        });
    }

    /**
     * Removes a device from the router whitelist
     *
     * @param params.key Router whitelist key
     * @param params.mac Device MAC address
     * @returns Whether the operation succeeds
     */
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

                    await page.waitForSelector('div[role="button"]');
                    const buttons = await row.$$('div[role="button"]');
                    let deleteButton = null;
                    for (const button of buttons) {
                        const html = await page.evaluate((el) => el.innerHTML, button);
                        if (html.includes("fill-rule") && html.includes("currentColor")) {
                            deleteButton = button;
                        }
                    }
                    if (!deleteButton) {
                        throw new Error("Router delete button was not found");
                    }

                    await page.evaluate((el) => el.click(), deleteButton);
                    await this.confirmAction({ page, text: "OK" });
                    return;
                }
                throw new Error("Router device or delete confirmation was not found");
            }
        });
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

    private async confirmAction({ page, text }: { page: Page; text: string }): Promise<void> {
        await page.waitForSelector('div[role="button"], button');
        const buttons = await page.$$('div[role="button"], button');
        for (const button of buttons) {
            const content = await page.evaluate((el) => el.textContent, button);
            if (content?.trim() === text) {
                await page.evaluate((el) => el.click(), button);
                return;
            }
        }
        throw new Error(`Router confirmation was not found: ${text}`);
    }

    /**
     * Opens the router access control page
     *
     * @returns Router access control page
     */
    private async openAccessControl(): Promise<Page> {
        this.browser = await this.getPuppeteerBrowser();
        const page = await this.browser.newPage();
        await page.goto(this.getUrl(), {
            waitUntil: "networkidle2",
            timeout: 30000
        });
        await page.waitForSelector('input[type="password"]', {
            visible: true,
            timeout: 15000
        });
        await page.click('input[type="password"]', {
            count: 3
        });
        await page.keyboard.press("Backspace");
        await page.type('input[type="password"]', this.getRouter().admin_pass, {
            delay: 50
        });
        const loginButton = await page.$('button, input[type="submit"], .login-btn');
        if (!loginButton) {
            throw new Error("No se ha encontrado el botón de acceso del router");
        }

        await Promise.all([
            loginButton.click(),
            page
                .waitForNavigation({
                    waitUntil: "networkidle2",
                    timeout: 30000
                })
                .catch(() => {})
        ]);
        await this.delay({});
        await page.evaluate(() => {
            window.location.hash = "/accessControl";
        });
        return page;
    }
}
