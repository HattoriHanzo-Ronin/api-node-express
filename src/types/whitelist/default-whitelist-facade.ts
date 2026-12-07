import type DevicesFacade from "../../facades/devices-facade.js";

export type WhitelistFacadeDependencies = { devicesFacade: Pick<DevicesFacade, "changeWhitelist"> };
