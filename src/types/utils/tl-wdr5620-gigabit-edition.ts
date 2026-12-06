import type { AddAllowParams, DeleteAllowParams, RouterWhitelistEntry } from "./router-automation.js";

export type ListWhitelistRequest = {
    data: { method: "do"; wlan_access: { get_white_list: Record<string, never> } };
};

export type WriteWhitelistRequest = DeleteAllowParams & {
    data:
        | {
              method: "add";
              wlan_access: { name: AddAllowParams["key"]; para: Omit<AddAllowParams, "key">; table: "white_list" };
          }
        | { method: "delete"; wlan_access: { name: [DeleteAllowParams["key"]] } };
};

export type WhitelistOperationResponse = { error_code?: unknown };

export type ListWhitelistResponse = WhitelistOperationResponse & {
    wlan_access: { white_list: Record<`white_list_${number}`, Pick<RouterWhitelistEntry, "mac" | "name">>[] };
};
