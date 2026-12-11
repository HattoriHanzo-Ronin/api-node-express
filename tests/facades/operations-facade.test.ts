import { beforeEach, describe, expect, it, vi } from "vitest";
import DefaultOperationsFacade from "../../src/facades/impl/default-operations-facade.js";
import type { OperationsFacadeDependencies } from "../../src/types/operations/default-operations-facade.js";

vi.mock("../../src/utils/logger/logger.js", () => ({
    default: { getLogger: () => ({ warn: vi.fn() }) }
}));

const createMocks = () => ({
    connectionsFacade: { getByDevices: vi.fn() },
    dataVersionsFacade: { getById: vi.fn().mockResolvedValue({ version: "3" }) },
    deviceOperationsFacade: {
        getAll: vi.fn(),
        getById: vi.fn(),
        getStatusForUpdate: vi.fn(),
        updateStatus: vi.fn(),
        updateItemStatus: vi.fn()
    },
    ftpOperationsFacade: { getAll: vi.fn() },
    socketSessionsFacade: { notify: vi.fn() },
    tx: async <Result>(execute: (clientTx: object) => Result | Promise<Result>) => execute({})
});

describe("OperationsFacade", () => {
    let mocks: ReturnType<typeof createMocks>;
    let operationsFacade: DefaultOperationsFacade<object>;
    let deviceOperationsFacade: ReturnType<typeof createMocks>["deviceOperationsFacade"];

    beforeEach(() => {
        mocks = createMocks();
        ({ deviceOperationsFacade } = mocks);
        operationsFacade = new DefaultOperationsFacade(mocks as unknown as OperationsFacadeDependencies<object>);
    });

    it("only exposes failed items in the failed history and paginates operations, not items", async () => {
        const { connectionsFacade } = mocks;
        const operation = { id: "operation-1", type: "UPDATE", status: "FAILED", device_id: "device-1" };
        const item = {
            id: "item-1",
            operation_id: operation.id,
            router_id: "router-1",
            ctype: "LAN",
            status: "FAILED"
        };
        deviceOperationsFacade.getAll.mockResolvedValue([
            {
                ...operation,
                device_data: { admin_pass: "secret", connections: [{ ctype: "LAN", mac: "AA:BB:CC:DD:EE:02" }] },
                items: [item, { ...item, id: "item-2", status: "ROLLED_BACK" }]
            },
            { ...operation, id: "operation-2", device_data: null, items: [item] }
        ]);
        connectionsFacade.getByDevices.mockResolvedValue(
            new Map([["device-1", [{ ctype: "LAN", mac: "AA:BB:CC:DD:EE:01" }]]])
        );

        await expect(
            operationsFacade.getFailedDevices({ page: 2, pageSize: 1, routerId: "router-1" }).then(({ page }) => page)
        ).resolves.toEqual({
            page: 2,
            pageSize: 1,
            hasMore: true,
            data: [
                {
                    ...operation,
                    items: [
                        {
                            id: "item-1",
                            router_id: "router-1",
                            ctype: "LAN",
                            status: "FAILED",
                            old_mac: "AA:BB:CC:DD:EE:01",
                            new_mac: "AA:BB:CC:DD:EE:02"
                        }
                    ]
                }
            ]
        });
        expect(deviceOperationsFacade.getAll).toHaveBeenCalledExactlyOnceWith({
            routerId: "router-1",
            statuses: ["FAILED"],
            failedItemsOnly: true,
            pagination: { page: 2, pageSize: 1 }
        });
        expect(connectionsFacade.getByDevices).toHaveBeenCalledExactlyOnceWith({ devicesId: ["device-1"] });
        expect(mocks.dataVersionsFacade.getById).toHaveBeenCalledExactlyOnceWith({ id: "failed_device_operations" });
    });

    it("returns all operation items without exposing serialized device data", async () => {
        const operation = { id: "operation-1", device_id: "device-1", status: "COMPLETED" };
        const item = { id: "item-1", router_id: "router-1", status: "COMPLETED" };
        deviceOperationsFacade.getAll.mockResolvedValue([
            {
                ...operation,
                device_data: { admin_pass: "secret" },
                items: [{ ...item, operation_id: operation.id }]
            }
        ]);

        await expect(operationsFacade.getDevices({ status: "COMPLETED", page: 1, pageSize: 25 })).resolves.toEqual({
            version: "3",
            page: { page: 1, pageSize: 25, hasMore: false, data: [{ ...operation, items: [item] }] }
        });
        expect(mocks.connectionsFacade.getByDevices).not.toHaveBeenCalled();
    });

    it("passes FTP filters to persistence and preserves nested items", async () => {
        const operation = { id: "operation", type: "MOVE", items: [{ id: "item", status: "APPLIED" }] };
        mocks.ftpOperationsFacade.getAll.mockResolvedValue([operation]);

        await expect(
            operationsFacade.getFtp({
                userId: "other-user",
                type: "MOVE",
                page: 1,
                pageSize: 25
            })
        ).resolves.toEqual({
            version: "3",
            page: { data: [operation], page: 1, pageSize: 25, hasMore: false }
        });
        expect(mocks.ftpOperationsFacade.getAll).toHaveBeenCalledExactlyOnceWith({
            type: "MOVE",
            userId: "other-user",
            pagination: { page: 1, pageSize: 25 }
        });
    });

    it.each([
        ["WHITELIST_CREATE", { new_mac: "AA:BB:CC:DD:EE:02" }],
        ["WHITELIST_DELETE", { old_mac: "AA:BB:CC:DD:EE:02" }]
    ])("maps the recorded MAC to the correct side for %s", async (type, macs) => {
        const item = { id: "item-1", router_id: "router-1", ctype: "LAN", status: "FAILED" };
        deviceOperationsFacade.getAll.mockResolvedValue([
            {
                id: "operation-1",
                device_id: "device-1",
                status: "FAILED",
                type,
                device_data: { connections: [{ ctype: "LAN", mac: "AA:BB:CC:DD:EE:02" }] },
                items: [item]
            }
        ]);
        mocks.connectionsFacade.getByDevices.mockResolvedValue(
            new Map([["device-1", [{ ctype: "LAN", mac: "AA:BB:CC:DD:EE:01" }]]])
        );

        const {
            page: {
                data: [operation]
            }
        } = await operationsFacade.getFailedDevices({ page: 1, pageSize: 25 });
        expect(operation.items).toEqual([{ ...item, ...macs }]);
    });

    it.each(["FAILED", "ROLLED_BACK"])("confirms a failed item when another item is %s", async (otherStatus) => {
        const params = { id: "operation-1", itemId: "item-1", resolved: true };
        deviceOperationsFacade.getStatusForUpdate.mockResolvedValue("FAILED");
        deviceOperationsFacade.getById.mockResolvedValue({
            items: [
                { id: params.itemId, status: "FAILED" },
                { id: "item-2", status: otherStatus }
            ]
        });

        await operationsFacade.resolveOperationItem(params);

        const { id, itemId } = params;
        expect(deviceOperationsFacade.getStatusForUpdate).toHaveBeenCalledExactlyOnceWith({ id, clientTx: {} });
        expect(deviceOperationsFacade.updateItemStatus).toHaveBeenCalledExactlyOnceWith({
            id: itemId,
            status: "ROLLED_BACK",
            clientTx: {}
        });
        if (otherStatus === "FAILED") {
            expect(deviceOperationsFacade.updateStatus).not.toHaveBeenCalled();
            return;
        }

        expect(deviceOperationsFacade.updateStatus).toHaveBeenCalledExactlyOnceWith({
            id,
            status: "ROLLED_BACK",
            clientTx: {}
        });
    });

    it("ignores an unconfirmed resolution and accepts an already resolved item", async () => {
        const params = { id: "operation-1", itemId: "item-1", resolved: false };
        await operationsFacade.resolveOperationItem(params);
        expect(deviceOperationsFacade.getStatusForUpdate).not.toHaveBeenCalled();

        deviceOperationsFacade.getStatusForUpdate.mockResolvedValue("ROLLED_BACK");
        deviceOperationsFacade.getById.mockResolvedValue({ items: [{ id: params.itemId, status: "ROLLED_BACK" }] });
        await operationsFacade.resolveOperationItem({ ...params, resolved: true });
        expect(deviceOperationsFacade.updateItemStatus).not.toHaveBeenCalled();
        expect(deviceOperationsFacade.updateStatus).not.toHaveBeenCalled();
    });

    it("publishes only operation versions that advanced and stops checking on shutdown", async () => {
        const { dataVersionsFacade, socketSessionsFacade } = mocks;
        const initial = { device_operations: "1", ftp_operations: "1", failed_device_operations: "1" };
        dataVersionsFacade.getById
            .mockResolvedValueOnce(initial)
            .mockResolvedValueOnce({ ...initial, device_operations: "2", ftp_operations: "2" })
            .mockResolvedValueOnce({
                ...initial,
                device_operations: "3",
                ftp_operations: "2",
                failed_device_operations: "2"
            });
        vi.useFakeTimers();
        try {
            operationsFacade.startWatching();
            expect(dataVersionsFacade.getById).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(1_999);
            expect(socketSessionsFacade.notify).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(socketSessionsFacade.notify.mock.calls).toEqual([
                [{ entity: "device_operations", data: { version: "2" } }],
                [{ entity: "ftp_operations", data: { version: "2" } }]
            ]);
            await vi.advanceTimersByTimeAsync(2_000);
            expect(socketSessionsFacade.notify).toHaveBeenLastCalledWith({
                entity: "failed_device_operations",
                data: { version: "2" }
            });
            operationsFacade.stopWatching();
            await vi.advanceTimersByTimeAsync(2_000);
            expect(dataVersionsFacade.getById).toHaveBeenCalledTimes(3);
        } finally {
            operationsFacade.stopWatching();
            vi.useRealTimers();
        }
    });
});
