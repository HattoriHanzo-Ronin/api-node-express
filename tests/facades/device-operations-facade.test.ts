import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
    CONNECTION_TYPE,
    DEVICE_OPERATION_ITEM_ACTION,
    DEVICE_OPERATION_ITEM_STATUS,
    DEVICE_OPERATION_STATUS,
    DEVICE_OPERATION_TYPE
} from "../../src/config/constants.js";
import DefaultDeviceOperationsFacade from "../../src/facades/impl/default-device-operations-facade.js";
import DefaultDeviceOperationsMapper from "../../src/mappers/impl/default-device-operations-mapper.js";
import type { DeviceOperationCreate } from "../../src/types/device-operations/device-operations-facade.js";
import type { DeviceOperationItemInput } from "../../src/types/device-operations/device-operations-mapper.js";
import type { DeviceOperation } from "../../src/types/device-operations/device-operations-model.js";
import type {
    DeviceOperationItem,
    DeviceOperationItemsWrite
} from "../../src/types/device-operations/device-operation-items-model.js";

const { add, delete: remove } = DEVICE_OPERATION_ITEM_ACTION;

function createFacade() {
    const operations = {
        getById: vi.fn(),
        getAll: vi.fn(),
        insert: vi.fn(),
        getStatusForUpdate: vi.fn(),
        updateStatus: vi.fn()
    };
    const items = { getByOperations: vi.fn(), insertMany: vi.fn(), updateStatus: vi.fn() };
    const facade = new DefaultDeviceOperationsFacade({
        deviceOperationsService: operations,
        deviceOperationItemsService: items,
        deviceOperationsMapper: DefaultDeviceOperationsMapper
    });
    return { facade, operations, items };
}

describe("DeviceOperationsFacade", () => {
    it("creates the operation and ordered router actions in the caller's transaction", async () => {
        const { facade, operations, items } = createFacade();
        const clientTx = {};
        const device_data = {
            name: "New name",
            ip: null,
            connections: [
                { mac: "AA:BB:CC:DD:EE:02", ctype: CONNECTION_TYPE.lan },
                { mac: "AA:BB:CC:DD:EE:03", ctype: CONNECTION_TYPE.wifi }
            ]
        };
        const operation = { device_id: "device", type: DEVICE_OPERATION_TYPE.update, device_data };
        const key = "white_list_1";
        const insertedItems = [
            { id: "first", position: 0 },
            { id: "second", position: 1 },
            { id: "third", position: 2 }
        ];
        operations.insert.mockResolvedValue({ id: "operation" });
        items.insertMany.mockResolvedValue(insertedItems);

        await expect(
            facade.create({
                clientTx,
                operation,
                items: [
                    { router_id: "router", action: remove, ctype: CONNECTION_TYPE.lan, key },
                    { router_id: "router", action: add, ctype: CONNECTION_TYPE.lan, key },
                    { router_id: "router-without-keys", action: add, ctype: CONNECTION_TYPE.wifi }
                ]
            })
        ).resolves.toEqual({ id: "operation", items: insertedItems });
        expect(operations.insert).toHaveBeenCalledWith({
            clientTx,
            operation: { ...operation, device_data: JSON.stringify(device_data) }
        });
        expect(items.insertMany).toHaveBeenCalledWith({
            clientTx,
            items: [
                {
                    operation_id: "operation",
                    router_id: "router",
                    action: remove,
                    ctype: CONNECTION_TYPE.lan,
                    key,
                    position: 0
                },
                {
                    operation_id: "operation",
                    router_id: "router",
                    action: add,
                    ctype: CONNECTION_TYPE.lan,
                    key,
                    position: 1
                },
                {
                    operation_id: "operation",
                    router_id: "router-without-keys",
                    action: add,
                    ctype: CONNECTION_TYPE.wifi,
                    key: null,
                    position: 2
                }
            ]
        });
    });

    it("requires at least one item from creation to persistence", () => {
        expectTypeOf<[]>().not.toExtend<DeviceOperationCreate<unknown>["items"]>();
        expectTypeOf<[DeviceOperationItemInput]>().toExtend<DeviceOperationCreate<unknown>["items"]>();
        expectTypeOf<[]>().not.toExtend<DeviceOperationItemsWrite>();
        expectTypeOf(DefaultDeviceOperationsMapper.toPersistence).returns.toEqualTypeOf<DeviceOperationItemsWrite>();
    });

    it("returns filtered operations with only their own items", async () => {
        const { facade, operations, items } = createFacade();
        const first: DeviceOperation = {
            id: "first",
            device_id: "device",
            type: DEVICE_OPERATION_TYPE.whitelistCreate,
            device_data: null,
            status: DEVICE_OPERATION_STATUS.pending,
            created_at: new Date(0)
        };
        const deviceData = { name: "New name", ssid: null, connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }] };
        const second: DeviceOperation = {
            ...first,
            id: "second",
            type: DEVICE_OPERATION_TYPE.update,
            device_data: JSON.stringify(deviceData)
        };
        const item: DeviceOperationItem = {
            id: "item",
            operation_id: "second",
            router_id: "router",
            action: add,
            ctype: CONNECTION_TYPE.lan,
            key: null,
            position: 0,
            status: DEVICE_OPERATION_ITEM_STATUS.pending
        };
        operations.getAll.mockResolvedValue([first, second]);
        items.getByOperations.mockResolvedValue([item]);
        const filters = { deviceId: first.device_id, statuses: [first.status] };

        await expect(facade.getAll(filters)).resolves.toEqual([
            { ...first, items: [] },
            { ...second, device_data: deviceData, items: [item] }
        ]);
        expect(operations.getAll).toHaveBeenCalledWith(filters);
        expect(items.getByOperations).toHaveBeenCalledExactlyOnceWith({ operationIds: ["first", "second"] });
    });
});
