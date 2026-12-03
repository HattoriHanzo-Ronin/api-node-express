import type WhitelistFacade from "../whitelist-facade.js";
import type RouterAutomation from "../../utils/devices-routers/automation/router-automation.js";
import type { Device } from "../../types/devices/devices-facade.js";
import type { RouterAutomationPayload } from "../../types/utils/router-automation.js";
import type {
    WhitelistFacadeDependencies,
    WhitelistRouterMutation
} from "../../types/whitelist/default-whitelist-facade.js";
import type { AllowedDevice, WhitelistParams } from "../../types/whitelist/whitelist-facade.js";
import ApiError from "../../utils/error/api-error.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";

const { deviceNotFound, whitelistRouterNotFound, connectionMacMismatch } = API_ERROR;

/**
 * Default whitelist facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultWhitelistFacade<Transaction> implements WhitelistFacade {
    private static readonly LOGGER = Logger.getLogger(DefaultWhitelistFacade);

    constructor(private readonly dependencies: WhitelistFacadeDependencies<Transaction>) {}

    /**
     * Creates a whitelist entry and synchronizes the router
     *
     * @param params.routerId Router identifier
     * @param params.allowedDevice Allowed device
     * @returns Allowed device identifier and MAC
     */
    async create({ routerId, allowedDevice }: WhitelistParams) {
        const started = performance.now();
        const device = await this.resolveAllowedDevice(allowedDevice);
        const { id, mac } = device;
        const routerImpl = await this.getRouterImpl(routerId);
        const key = await this.dependencies.whitelistService.getKey({
            routerId,
            generateKey: (keys) => routerImpl.generateKey({ keys })
        });
        await this.syncRouter({
            routerImpl,
            device,
            add: true,
            write: async (clientTx) => {
                await this.dependencies.whitelistService.create({
                    clientTx,
                    whitelist: { router_id: routerId, connection_mac: mac, key }
                });
                return { key };
            }
        });
        DefaultWhitelistFacade.LOGGER.info({
            event: LOG_EVENT.whitelistOperationCompleted,
            message: "Device added in router whitelist",
            context: `Router: ${routerId}\nDevice: ${id}\nOperation: add\nDuration: ${performance.now() - started} ms`
        });
        return { id, mac };
    }

    /**
     * Deletes a whitelist entry and synchronizes the router
     *
     * @param params.routerId Router identifier
     * @param params.allowedDevice Allowed device
     * @returns Allowed device identifier and MAC
     */
    async delete({ routerId, allowedDevice }: WhitelistParams) {
        const started = performance.now();
        const device = await this.resolveAllowedDevice(allowedDevice);
        const { id, mac } = device;
        const routerImpl = await this.getRouterImpl(routerId);
        const deleted = await this.syncRouter({
            routerImpl,
            device,
            add: false,
            write: (clientTx) => this.dependencies.whitelistService.delete({ clientTx, routerId, mac })
        });
        if (deleted) {
            DefaultWhitelistFacade.LOGGER.info({
                event: LOG_EVENT.whitelistOperationCompleted,
                message: "Device removed in router whitelist",
                context: `Router: ${routerId}\nDevice: ${id}\nOperation: delete\nDuration: ${performance.now() - started} ms`
            });
        }

        return { id, mac };
    }

    private async syncRouter({
        routerImpl,
        device: { name, mac },
        add,
        write
    }: WhitelistRouterMutation<Transaction>): Promise<boolean> {
        const versions = await this.dependencies.tx(async (clientTx) => {
            const entry = await write(clientTx);
            if (entry === null) {
                return null;
            }

            const { key } = entry;
            const versions = await this.dependencies.dataVersionsFacade.getChanged({ clientTx });
            if (add) {
                await routerImpl.create({ key, name, mac });
            } else {
                await routerImpl.delete({ key, mac });
            }

            return versions;
        });
        if (versions === null) {
            return false;
        }

        this.dependencies.socketSessionsFacade.notify({ versions });
        return true;
    }

    private async getRouterImpl(id: string): Promise<RouterAutomation> {
        try {
            const router = await this.dependencies.devicesFacade.getById({ id });
            return new this.dependencies.routerAutomation({ router: router as RouterAutomationPayload });
        } catch (err) {
            ApiError.handle([
                {
                    condition: err instanceof ApiError && err.code === deviceNotFound,
                    message: "El router no existe",
                    status: 404,
                    apiError: whitelistRouterNotFound,
                    cause: err
                }
            ]);
            throw err;
        }
    }

    private async resolveAllowedDevice({ id, mac }: AllowedDevice): Promise<AllowedDevice & Pick<Device, "name">> {
        const { name, connections } = await this.dependencies.devicesFacade.getById({ id });
        ApiError.handle([
            {
                condition: !connections.some(({ mac: connectionMac }) => connectionMac === mac),
                message: "La mac no pertenece al dispositivo especificado",
                status: 400,
                apiError: connectionMacMismatch
            }
        ]);
        return { id, name, mac };
    }
}
