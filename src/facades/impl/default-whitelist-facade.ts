import type WhitelistFacade from "../whitelist-facade.js";
import type { WhitelistFacadeDependencies } from "../../types/whitelist/default-whitelist-facade.js";
import type { AllowedDevice, ChangeWhitelistParams, WhitelistParams } from "../../types/whitelist/whitelist-facade.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";

/**
 * Default whitelist facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultWhitelistFacade implements WhitelistFacade {
    private static readonly LOGGER = Logger.getLogger(DefaultWhitelistFacade);
    private readonly devicesFacade: WhitelistFacadeDependencies["devicesFacade"];

    constructor({ devicesFacade }: WhitelistFacadeDependencies) {
        this.devicesFacade = devicesFacade;
    }

    async create(params: WhitelistParams) {
        return this.change({ ...params, add: true });
    }

    async delete(params: WhitelistParams) {
        return this.change({ ...params, add: false });
    }

    private async change({ routerId, allowedDevice, add }: ChangeWhitelistParams): Promise<AllowedDevice> {
        const started = performance.now();
        let operationId: string | undefined;
        const changed = await this.devicesFacade.changeWhitelist({
            routerId,
            allowedDevice,
            add,
            onPrepared: (id) => {
                operationId = id;
            }
        });
        if (changed) {
            DefaultWhitelistFacade.LOGGER.info({
                event: LOG_EVENT.whitelistOperationCompleted,
                message: add ? "Device added in router whitelist" : "Device removed in router whitelist",
                context: `Router: ${routerId}\nDevice: ${allowedDevice.id}\nMAC: ${allowedDevice.mac}\nOperation: ${add ? "whitelist_create" : "whitelist_delete"}${operationId ? `\noperationId: ${operationId}` : ""}\nDuration: ${performance.now() - started} ms`
            });
        }

        return allowedDevice;
    }
}
