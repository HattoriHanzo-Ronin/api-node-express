import axios from "axios";
import type {
    AddAllowParams,
    DeleteAllowParams,
    GeneratedKeysParams,
    RouterWhitelistEntry
} from "../../../../../types/utils/router-automation.js";
import type {
    ListWhitelistRequest,
    ListWhitelistResponse,
    WhitelistOperationResponse,
    WriteWhitelistRequest
} from "../../../../../types/utils/tl-wdr5620-gigabit-edition.js";
import AbstractRouter from "../abstract-router.js";
import LOG_EVENT from "../../../../../config/log-events.js";
import Logger from "../../../../logger/logger.js";

/**
 * TP-Link TL-WDR5620 Gigabit Edition router implementation
 *
 * @author HattoriHanzo-Ronin
 */
export default class TLWDR5620GigabitEditionRouter extends AbstractRouter {
    private static readonly LOGGER = Logger.getLogger(TLWDR5620GigabitEditionRouter);
    private readonly client = this.getAxiosClient();

    getCapabilities() {
        return {
            addAllow: true,
            deleteAllow: true
        };
    }

    generateKey({ keys }: GeneratedKeysParams) {
        let num = 0;
        keys.sort((a, b) => {
            const aK = Number(a.key.split("_").pop());
            const bK = Number(b.key.split("_").pop());
            return aK - bK;
        });
        for (let ind = 0; ind < keys.length; ind++) {
            num = Number(keys[ind].key.split("_").pop());
            if (num - ind > 1) {
                return `white_list_${num - 1}`;
            }
        }
        return `white_list_${num + 1}`;
    }

    async list() {
        return this.postOnRouter({ data: { method: "do", wlan_access: { get_white_list: {} } } });
    }

    async addAllow({ key, mac, name }: AddAllowParams) {
        return this.postOnRouter({
            data: {
                method: "add",
                wlan_access: {
                    name: key,
                    para: { mac: mac.replaceAll(":", "-"), name },
                    table: "white_list"
                }
            },
            key,
            mac
        });
    }

    async deleteAllow({ key, mac }: DeleteAllowParams) {
        return this.postOnRouter({
            data: { method: "delete", wlan_access: { name: [key] } },
            key,
            mac
        });
    }

    private async postOnRouter(params: ListWhitelistRequest): Promise<RouterWhitelistEntry[] | null>;
    private async postOnRouter(params: WriteWhitelistRequest): Promise<boolean>;
    private async postOnRouter(
        params: ListWhitelistRequest | WriteWhitelistRequest
    ): Promise<RouterWhitelistEntry[] | boolean | null> {
        const { data } = params;
        const operation = data.method === "do" ? "list" : data.method;
        let stok: string | undefined;
        let resultData: unknown;
        try {
            stok = await this.loginOnRouter();
            const { data: response } = await this.client.post<ListWhitelistResponse | WhitelistOperationResponse>(
                `${this.getUrl()}/stok=${stok}/ds`,
                data,
                { headers: { "Content-Type": "application/json" } }
            );
            resultData = response;
            const code = response?.error_code;
            if (typeof code === "number" && code !== 0) {
                throw new Error(`Router rejected automation operation with code ${code}`);
            }

            if (code !== 0) {
                throw new Error("Router returned an invalid automation response");
            }

            if (operation !== "list") {
                return true;
            }

            if (!("wlan_access" in response) || !Array.isArray(response.wlan_access?.white_list)) {
                throw new Error("Router returned an invalid whitelist response");
            }

            return this.mapWhitelist(response);
        } catch (error) {
            const { id, admin_pass, ip } = this.getRouter();
            if (axios.isAxiosError(error)) {
                resultData ??= error.response?.data;
            }

            const context = [`Router: ${id}`];
            if ("mac" in params) {
                const { key, mac } = params;
                context.push(`Device MAC: ${mac}`, `Key: ${key}`);
            }

            context.push(`Operation: ${operation}`);
            TLWDR5620GigabitEditionRouter.LOGGER.warn({
                event: LOG_EVENT.routerAutomationError,
                message: "Router automation failed",
                context: context.join("\n"),
                error: { cause: error, result: resultData },
                redact: stok === undefined ? [admin_pass, ip] : [admin_pass, ip, stok],
                completeResult: true
            });
            return operation === "list" ? null : false;
        }
    }

    private mapWhitelist({ wlan_access: { white_list } }: ListWhitelistResponse): RouterWhitelistEntry[] {
        return white_list.map((entry) => {
            const items = Object.entries(entry);
            const [key, device] = items[0] ?? [];
            if (
                items.length !== 1 ||
                !key ||
                !/^white_list_\d+$/.test(key) ||
                typeof device?.mac !== "string" ||
                typeof device?.name !== "string"
            ) {
                throw new Error("Router returned an invalid whitelist entry");
            }

            const { mac, name } = device;
            return { key, mac: mac.replaceAll("-", ":").toUpperCase(), name: this.decodeName(name) };
        });
    }

    private decodeName(name: string): string {
        try {
            return decodeURIComponent(name);
        } catch {
            return name;
        }
    }

    private async loginOnRouter(): Promise<string> {
        const securityEncode = () => {
            const password = this.getRouter().admin_pass;
            const key = "RDpbLfCPsJZ7fiv";
            const dict =
                "yLwVl0zKqws7LgKPRQ84Mdt708T1qQ3Ha7xv3H7NyU84p21BriUWBU43odz3iP4rBL3cD02KZciXTys" +
                "VXiV8ngg6vL48rPJyAUw0HurW20xqxv9aYb4M9wK1Ae0wlro510qXeU07kV57fQMc8L6aLgMLwygtc0F10a0Dg70TOoou" +
                "yFhdysuRMO51yY5ZlOZZLEal1h0t9YQW0Ko7oBwmCAHoic4HYbUyVeU3sfQ1xtXcPcf1aT303wAQhv66qzW";
            const g = key.length;
            const h = password.length;
            const k = dict.length;
            const f = g > h ? g : h;
            let e = "";

            for (let p = 0; p < f; p++) {
                let l = 187;
                let n = 187;

                if (p >= g) {
                    n = password.charCodeAt(p);
                }

                if (p < g && p >= h) {
                    l = key.charCodeAt(p);
                }

                if (p < g && p < h) {
                    l = key.charCodeAt(p);
                    n = password.charCodeAt(p);
                }

                e += dict.charAt((l ^ n) % k);
            }

            return e;
        };
        const { data } = await this.client.post<{ stok: string }>(
            this.getUrl(),
            { login: { password: securityEncode() }, method: "do" },
            { headers: { "Content-Type": "application/json" } }
        );
        return data.stok;
    }
}
