import type { WebSocket } from "ws";
import type WhitelistService from "../../services/whitelist-service.js";
import type DevicesFacade from "../../facades/devices-facade.js";
import type SocketSessionsFacade from "../../facades/socket-sessions-facade.js";
import type { DevicesFacadeDependencies } from "../devices/default-devices-facade.js";
import type RouterAutomation from "../../utils/devices-routers/automation/router-automation.js";
import type { AllowedDevice } from "./whitelist-facade.js";
import type { Whitelist } from "./whitelist-model.js";

export type WhitelistFacadeDependencies<Transaction> = {
    whitelistService: WhitelistService<Transaction>;
    devicesFacade: DevicesFacade;
    dataVersionsFacade: DevicesFacadeDependencies<Transaction>["dataVersionsFacade"];
    routerAutomation: DevicesFacadeDependencies<Transaction>["routerAutomation"];
    socketSessionsFacade: SocketSessionsFacade<WebSocket>;
    tx: DevicesFacadeDependencies<Transaction>["tx"];
};

export type WhitelistRouterMutation<Transaction> = {
    routerImpl: RouterAutomation;
    device: AllowedDevice & { name: string };
    add: boolean;
    write: (clientTx: Transaction) => Promise<Pick<Whitelist, "key"> | null>;
};
