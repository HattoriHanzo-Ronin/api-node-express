import type { RouterDevice } from "../devices/devices-facade.js";
import type { Connection } from "../connections/connections-model.js";
import type { Whitelist, WhitelistKey } from "../whitelist/whitelist-model.js";

export type RouterCapabilities = {
    addAllow: boolean;
    deleteAllow: boolean;
};

export type RouterAutomationPayload = Pick<RouterDevice, "id" | "name" | "model" | "ip" | "admin_pass">;

export type GeneratedKeysParams = {
    keys: WhitelistKey[];
};

export type RouterWhitelistEntry = Pick<Whitelist, "key"> & Pick<Connection, "mac"> & { name: string };

export type AddAllowParams = RouterWhitelistEntry;

export type DeleteAllowParams = Omit<AddAllowParams, "name">;
