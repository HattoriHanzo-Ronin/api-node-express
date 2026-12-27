import { beforeEach, describe, expect, it, vi } from "vitest";

const LOGGER = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => LOGGER } }));

import DefaultWhitelistFacade from "../../src/facades/impl/default-whitelist-facade.js";

const PARAMS = { routerId: "router-1", allowedDevice: { id: "device-1", mac: "AA:BB:CC:DD:EE:01" } };

describe("WhitelistFacade", () => {
    const devicesFacade = { changeWhitelist: vi.fn() };
    const facade = new DefaultWhitelistFacade({ devicesFacade });

    beforeEach(() => vi.resetAllMocks());

    it.each(["create", "delete"] as const)("returns the existing response after a journaled %s", async (method) => {
        devicesFacade.changeWhitelist.mockImplementation(async ({ onPrepared }) => {
            onPrepared("operation-id");
            return true;
        });
        await expect(facade[method](PARAMS)).resolves.toEqual(PARAMS.allowedDevice);
        expect(devicesFacade.changeWhitelist).toHaveBeenCalledExactlyOnceWith({
            ...PARAMS,
            add: method === "create",
            onPrepared: expect.any(Function)
        });
        expect(LOGGER.info).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                event: "whitelist.operation.completed",
                context: expect.stringContaining(
                    `MAC: ${PARAMS.allowedDevice.mac}\nOperation: whitelist_${method}\noperationId: operation-id\nDuration:`
                )
            })
        );
    });

    it("does not report a whitelist change when the entry was already absent", async () => {
        devicesFacade.changeWhitelist.mockResolvedValue(false);
        await expect(facade.delete(PARAMS)).resolves.toEqual(PARAMS.allowedDevice);
        expect(LOGGER.info).not.toHaveBeenCalled();
    });

    it("propagates the error from the device operation", async () => {
        const error = new Error("Device operation failed");
        devicesFacade.changeWhitelist.mockRejectedValue(error);
        await expect(facade.create(PARAMS)).rejects.toBe(error);
        expect(LOGGER.info).not.toHaveBeenCalled();
    });
});
