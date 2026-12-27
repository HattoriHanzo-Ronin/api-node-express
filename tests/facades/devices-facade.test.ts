import { beforeEach, describe, expect, it, vi } from "vitest";
import DevicesFacade from "../../src/facades/impl/default-devices-facade.js";
import DevicesMapper from "../../src/mappers/impl/default-devices-mapper.js";
import type { DevicesFacadeDependencies } from "../../src/types/devices/default-devices-facade.js";
import type { DeviceOperationCreate } from "../../src/types/device-operations/device-operations-facade.js";
import type { CreateDevice } from "../../src/types/devices/devices-facade.js";
import type { RouterWhitelistEntry } from "../../src/types/utils/router-automation.js";
import type { Connection } from "../../src/types/connections/connections-model.js";
import type { DeviceMapperParams, DevicesMapperParams } from "../../src/types/devices/devices-mapper.js";
import ApiError from "../../src/utils/error/api-error.js";
import API_ERROR from "../../src/config/errors.js";
const logger = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => logger } }));

const createDevicesServiceMock = () => ({
    getAll: vi.fn(),
    getById: vi.fn(),
    getAllowedDevices: vi.fn(),
    getNotAllowedDevices: vi.fn(),
    getRoutersByAllowedDevice: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn()
});
const createDataVersionsMock = () => ({
    getChanged: vi.fn().mockResolvedValue({ devices: "2" }),
    getById: vi.fn(({ id }: { id: string | string[] }) => {
        if (Array.isArray(id)) {
            return Promise.resolve({ devices: "2", whitelist: "3" });
        }
        return Promise.resolve({ version: id === "devices" ? "2" : "3" });
    })
});
const createDevicesMapperMock = () => ({
    createDeviceSource: vi.fn((source) => source),
    deviceToDomain: vi.fn(({ source, connections }: DeviceMapperParams) => ({ ...source, connections })),
    devicesToDomain: vi.fn((source: DevicesMapperParams) => source.devices),
    routersToAutomation: vi.fn((source) => source)
});
const createConnectionsFacadeMock = () => ({
    getByDevices: vi.fn().mockResolvedValue(new Map()),
    connectionsByDeviceToDomain: vi.fn(
        ({ source }: { source: Connection[] }) =>
            new Map(source.map(({ device_id: deviceId, mac, ctype }) => [deviceId, [{ mac, ctype }]]))
    ),
    createMany: vi.fn(),
    update: vi.fn()
});
const createRouterState = (initialEntries: RouterWhitelistEntry[] = []) => {
    const entries = new Map(initialEntries.map((entry) => [entry.mac, entry]));
    return {
        list: vi.fn(async () => Array.from(entries.values())),
        generateKey: vi.fn(() => "white_list_1"),
        delete: vi.fn(async ({ mac }: Pick<RouterWhitelistEntry, "mac">) => {
            entries.delete(mac);
        }),
        create: vi.fn(async (entry: RouterWhitelistEntry) => {
            entries.set(entry.mac, entry);
        })
    };
};
const createRouterAutomationMock = () =>
    vi.fn(function RouterAutomation() {
        return createRouterState();
    });
const createRouterCpanelMock = () => ({ create: vi.fn(), navigate: vi.fn(), close: vi.fn() });
const createDeviceOperationsMock = () => ({
    getById: vi.fn(),
    getAll: vi.fn().mockResolvedValue([]),
    create: vi.fn(async ({ items }: DeviceOperationCreate<object>) => ({
        id: "operation-1",
        items: items.map((_, position) => ({ id: `item-${position}`, position }))
    })),
    getStatusForUpdate: vi.fn(),
    updateStatus: vi.fn(async ({ id }: { id: string }) => ({ id })),
    updateItemStatus: vi.fn(async ({ id }: { id: string }) => ({ id }))
});
const createSocketSessionsMock = () => ({ notify: vi.fn() });

describe("DevicesFacade", () => {
    let devicesService: ReturnType<typeof createDevicesServiceMock>;
    let dataVersionsFacade: ReturnType<typeof createDataVersionsMock>;
    let devicesMapper: ReturnType<typeof createDevicesMapperMock>;
    let connectionsFacade: ReturnType<typeof createConnectionsFacadeMock>;
    let routerAutomation: ReturnType<typeof createRouterAutomationMock>;
    let routerCpanel: ReturnType<typeof createRouterCpanelMock>;
    let socketSessionsFacade: ReturnType<typeof createSocketSessionsMock>;
    let devicesFacade: DevicesFacade<object>;
    let deviceOperationsFacade: ReturnType<typeof createDeviceOperationsMock>;
    const whitelistService = {
        getKey: vi.fn().mockResolvedValue("white_list_1"),
        create: vi.fn().mockResolvedValue(null),
        delete: vi.fn().mockResolvedValue({ key: "white_list_1" })
    };
    let txCount: number;
    let failCommitAt: number | undefined;
    const commitError = new Error("COMMIT failed");
    const tx = async <Result>(cb: (clientTx: object) => Result | Promise<Result>): Promise<Result> => {
        const current = ++txCount;
        const result = await cb({});
        if (current === failCommitAt) {
            throw commitError;
        }

        return result;
    };

    beforeEach(() => {
        vi.clearAllMocks();
        txCount = 0;
        failCommitAt = undefined;
        deviceOperationsFacade = createDeviceOperationsMock();
        devicesService = createDevicesServiceMock();
        dataVersionsFacade = createDataVersionsMock();
        devicesMapper = createDevicesMapperMock();
        connectionsFacade = createConnectionsFacadeMock();
        routerAutomation = createRouterAutomationMock();
        routerCpanel = createRouterCpanelMock();
        socketSessionsFacade = createSocketSessionsMock();
        devicesFacade = new DevicesFacade({
            devicesService,
            whitelistService,
            deviceOperationsFacade,
            dataVersionsFacade:
                dataVersionsFacade as unknown as DevicesFacadeDependencies<object>["dataVersionsFacade"],
            devicesMapper: devicesMapper as unknown as DevicesFacadeDependencies<object>["devicesMapper"],
            connectionsFacade: connectionsFacade as unknown as DevicesFacadeDependencies<object>["connectionsFacade"],
            routerAutomation: routerAutomation as unknown as DevicesFacadeDependencies<object>["routerAutomation"],
            routerCpanel,
            socketSessionsFacade:
                socketSessionsFacade as unknown as DevicesFacadeDependencies<object>["socketSessionsFacade"],
            tx
        });
    });

    it("should get all devices and map their connections", async () => {
        devicesService.getAll.mockResolvedValue([{ id: "device-1", name: "Desktop" }]);
        connectionsFacade.getByDevices.mockResolvedValue(
            new Map([["device-1", [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]]])
        );

        await expect(devicesFacade.getAll()).resolves.toEqual({
            version: "2",
            data: [{ id: "device-1", name: "Desktop" }]
        });
        expect(connectionsFacade.getByDevices).toHaveBeenCalledWith({ devicesId: ["device-1"] });
        expect(devicesMapper.devicesToDomain).toHaveBeenCalledWith({
            devices: [{ id: "device-1", name: "Desktop" }],
            connectionsByDevice: new Map([["device-1", [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]]])
        });
    });

    it.each([
        { add: true, commitLost: false },
        { add: false, commitLost: false },
        { add: true, commitLost: true }
    ])(
        "journals a direct whitelist change (add: $add, lost COMMIT response: $commitLost)",
        async ({ add, commitLost }) => {
            const id = "device-1";
            const routerId = "router-1";
            const mac = "AA:BB:CC:DD:EE:01";
            const key = "white_list_1";
            const connection = { mac, ctype: "LAN" };
            const router = {
                id: routerId,
                name: "Router",
                type: "ROUTER",
                model: "TP-Link TL-WDR5620 Gigabit Edition",
                ip: "192.168.1.1",
                admin_pass: "secret"
            };
            vi.spyOn(devicesFacade, "getById").mockResolvedValue({
                id,
                name: "Desktop",
                type: "CLIENT",
                connections: [{ mac, ctype: "LAN" }]
            });
            devicesService.getById.mockResolvedValue(router);
            devicesService.getRoutersByAllowedDevice.mockResolvedValue(
                add ? [] : [{ ...router, connections: [{ ...connection, key }] }]
            );
            if (commitLost) {
                failCommitAt = 2;
                deviceOperationsFacade.getStatusForUpdate.mockResolvedValue("COMPLETED");
            }

            const onPrepared = vi.fn();
            await expect(
                devicesFacade.changeWhitelist({ routerId, allowedDevice: { id, mac }, add, onPrepared })
            ).resolves.toBe(true);
            expect(onPrepared).toHaveBeenCalledExactlyOnceWith("operation-1");

            const automation = routerAutomation.mock.results[0].value;
            const mutateRouter = add ? automation.create : automation.delete;
            const writeDatabase = add ? whitelistService.create : whitelistService.delete;
            expect(deviceOperationsFacade.create).toHaveBeenCalledExactlyOnceWith({
                clientTx: {},
                operation: {
                    device_id: id,
                    type: add ? "WHITELIST_CREATE" : "WHITELIST_DELETE",
                    device_data: { name: "Desktop", connections: [connection] }
                },
                items: [{ router_id: routerId, ctype: "LAN", key, action: add ? "ADD" : "DEL" }]
            });
            expect(deviceOperationsFacade.create).toHaveBeenCalledBefore(mutateRouter);
            expect(mutateRouter).toHaveBeenCalledBefore(writeDatabase);
            expect(automation.list).not.toHaveBeenCalled();
            expect(writeDatabase).toHaveBeenCalledExactlyOnceWith(
                add
                    ? { clientTx: {}, whitelist: { router_id: routerId, connection_mac: mac, key } }
                    : { clientTx: {}, routerId, mac }
            );
            expect(deviceOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
                id: "operation-1",
                status: "COMPLETED",
                clientTx: {}
            });
            expect(socketSessionsFacade.notify).toHaveBeenCalledOnce();
        }
    );

    it.each([
        { adding: true, status: "IN_PROGRESS", observedName: "Desktop", creates: 0, deletes: 0 },
        { adding: false, status: "IN_PROGRESS", observedName: null, creates: 0, deletes: 0 },
        { adding: false, status: "IN_PROGRESS", observedName: "Other name", creates: 0, deletes: 1 },
        { adding: true, status: "PENDING", observedName: null, creates: 1, deletes: 0 },
        { adding: false, status: "ROLLING_BACK", observedName: null, creates: 1, deletes: 0 }
    ])(
        "recovers a direct whitelist change ($adding, $status, observed name: $observedName)",
        async ({ adding, status, observedName, creates, deletes }) => {
            const id = "device-1";
            const operationId = "operation-1";
            const routerId = "router-1";
            const mac = "AA:BB:CC:DD:EE:01";
            const key = "white_list_1";
            const entry = { key, mac, name: "Desktop" };
            const connection = { mac, ctype: "LAN" };
            deviceOperationsFacade.getAll.mockResolvedValue([
                {
                    id: operationId,
                    device_id: id,
                    type: adding ? "WHITELIST_CREATE" : "WHITELIST_DELETE",
                    device_data: { name: entry.name, connections: [connection] },
                    items: [
                        {
                            id: "item-0",
                            operation_id: operationId,
                            router_id: routerId,
                            ctype: connection.ctype,
                            status: status === "PENDING" ? "PENDING" : "IN_PROGRESS",
                            action: adding ? "ADD" : "DEL",
                            position: 0,
                            key
                        }
                    ]
                }
            ]);
            deviceOperationsFacade.getStatusForUpdate.mockResolvedValue(status);
            devicesService.getById.mockResolvedValueOnce({ id, name: entry.name }).mockResolvedValueOnce({
                id: routerId,
                type: "ROUTER",
                name: "Router",
                model: "TP-Link TL-WDR5620 Gigabit Edition",
                ip: "192.168.1.1",
                admin_pass: "secret"
            });
            const automation = createRouterState(observedName === null ? [] : [{ ...entry, name: observedName }]);
            routerAutomation.mockImplementationOnce(function RouterAutomation() {
                return automation;
            });

            await devicesFacade.recoverOperations();

            expect(automation.list).toHaveBeenCalledOnce();
            expect(automation.create).toHaveBeenCalledTimes(creates);
            expect(automation.delete).toHaveBeenCalledTimes(deletes);
            if (deletes) {
                expect(automation.delete).toHaveBeenCalledWith({ mac, key });
                expect(automation.delete).toHaveBeenCalledBefore(whitelistService.delete);
            }

            expect(whitelistService.getKey).not.toHaveBeenCalled();
            expect(deviceOperationsFacade.create).not.toHaveBeenCalled();
            if (status === "ROLLING_BACK") {
                expect(automation.create).toHaveBeenCalledWith(entry);
                expect(whitelistService.delete).not.toHaveBeenCalled();
                expect(whitelistService.create).not.toHaveBeenCalled();
                expect(deviceOperationsFacade.updateItemStatus).toHaveBeenLastCalledWith({
                    id: "item-0",
                    status: "ROLLED_BACK"
                });
                return;
            }

            const writeDatabase = adding ? whitelistService.create : whitelistService.delete;
            expect(writeDatabase).toHaveBeenCalledOnce();
            expect(deviceOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
                id: operationId,
                status: "COMPLETED",
                clientTx: {}
            });
        }
    );

    it.each([
        ["allowed", "getAllowedDevices"],
        ["not allowed", "getNotAllowedDevices"]
    ] as const)("should return %s devices mapped with their connections", async (_, method) => {
        const rows = [{ id: "device-1", name: "Desktop", type: "CLIENT", ctype: "LAN", mac: "AA:BB:CC:DD:EE:01" }];
        devicesService[method].mockResolvedValue(rows);
        devicesFacade = new DevicesFacade({
            devicesService,
            whitelistService,
            deviceOperationsFacade,
            dataVersionsFacade:
                dataVersionsFacade as unknown as DevicesFacadeDependencies<object>["dataVersionsFacade"],
            devicesMapper: new DevicesMapper({
                routerAutomation: routerAutomation as unknown as DevicesFacadeDependencies<object>["routerAutomation"]
            }),
            connectionsFacade: connectionsFacade as unknown as DevicesFacadeDependencies<object>["connectionsFacade"],
            routerAutomation: routerAutomation as unknown as DevicesFacadeDependencies<object>["routerAutomation"],
            routerCpanel,
            socketSessionsFacade:
                socketSessionsFacade as unknown as DevicesFacadeDependencies<object>["socketSessionsFacade"],
            tx
        });

        await expect(devicesFacade[method]({ routerId: "router-1" })).resolves.toEqual({
            version: { devices: "2", whitelist: "3" },
            data: [
                {
                    id: "device-1",
                    name: "Desktop",
                    type: "CLIENT",
                    connections: [{ ctype: "LAN", mac: "AA:BB:CC:DD:EE:01" }]
                }
            ]
        });
        expect(devicesService[method]).toHaveBeenCalledWith({ routerId: "router-1" });
        expect(dataVersionsFacade.getById).toHaveBeenCalledWith({ id: ["devices", "whitelist"] });
    });

    it("should create a device with its connections in a transaction", async () => {
        const device = {
            name: "Desktop",
            type: "CLIENT",
            connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]
        };
        devicesService.create.mockResolvedValue({ id: "device-1", name: "Desktop", type: "CLIENT" });
        connectionsFacade.createMany.mockResolvedValue([{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]);
        const deviceData = { name: device.name, type: device.type };

        await expect(devicesFacade.create({ device: device as unknown as CreateDevice })).resolves.toEqual({
            id: "device-1",
            name: "Desktop",
            type: "CLIENT",
            connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]
        });
        expect(devicesService.create).toHaveBeenCalledWith({ clientTx: {}, device: deviceData });
        expect(connectionsFacade.createMany).toHaveBeenCalledWith({
            clientTx: {},
            deviceId: "device-1",
            connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]
        });
        expect(dataVersionsFacade.getChanged).toHaveBeenCalledWith({ clientTx: {} });
        expect(dataVersionsFacade.getById).not.toHaveBeenCalled();
        expect(socketSessionsFacade.notify).toHaveBeenCalledWith({ versions: { devices: "2" } });
    });

    it("should create a router control panel session from a stored router", async () => {
        vi.spyOn(devicesFacade, "getById").mockResolvedValue({
            id: "router-1",
            name: "Router principal",
            type: "ROUTER",
            ip: "192.168.1.1",
            admin_pass: "RouterPassword123!",
            connections: []
        });
        routerCpanel.create.mockResolvedValue({ id: "session-id" });

        await expect(
            devicesFacade.createRouterCpanel({
                authUser: { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["NET"] },
                routerId: "router-1",
                clientType: "desktop",
                language: "es-ES",
                theme: "light"
            })
        ).resolves.toEqual({ id: "session-id" });
        expect(routerCpanel.create).toHaveBeenCalledWith({
            ownerId: "user-id",
            routerName: "Router principal",
            routerIp: "192.168.1.1",
            routerPassword: "RouterPassword123!",
            clientType: "desktop",
            language: "es-ES",
            theme: "light"
        });
    });

    it("should reject a control panel session for a non-router device", async () => {
        vi.spyOn(devicesFacade, "getById").mockResolvedValue({
            id: "device-1",
            name: "Desktop",
            type: "CLIENT",
            connections: []
        });
        await expect(
            devicesFacade.createRouterCpanel({
                authUser: { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["NET"] },
                routerId: "device-1",
                clientType: "desktop",
                theme: "dark"
            })
        ).rejects.toMatchObject({ code: "ROUTER_CPANEL_NOT_ROUTER", status: 400 });
    });

    it("should proxy router control panel actions under the authenticated owner", async () => {
        routerCpanel.navigate.mockResolvedValue(undefined);
        routerCpanel.close.mockResolvedValue(undefined);
        const authUser = { iat: 1_800_000_000, exp: 1_900_000_000, id: "user-id", roles: ["NET" as const] };
        await devicesFacade.navigateRouterCpanel({ authUser, sessionId: "session-id", action: "reload" });
        await devicesFacade.closeRouterCpanel({ authUser, sessionId: "session-id" });
        expect(routerCpanel.navigate).toHaveBeenCalledWith({
            sessionId: "session-id",
            ownerId: "user-id",
            action: "reload"
        });
        expect(routerCpanel.close).toHaveBeenCalledWith({ sessionId: "session-id", ownerId: "user-id" });
    });

    it("records a separate action for each authorized connection when renaming a device", async () => {
        const data = { id: "device-1", name: "New Name" };
        const connections = [
            { mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" },
            { mac: "AA:BB:CC:DD:EE:02", ctype: "WIFI" }
        ] as const;
        vi.spyOn(devicesFacade, "getById")
            .mockResolvedValueOnce({
                id: "device-1",
                name: "Old Name",
                type: "CLIENT",
                connections: [...connections]
            })
            .mockResolvedValueOnce({
                id: "device-1",
                name: "New Name",
                type: "CLIENT",
                connections: [...connections]
            });
        devicesService.update.mockResolvedValue({ id: "device-1", name: "New Name", type: "CLIENT" });
        devicesService.getRoutersByAllowedDevice.mockResolvedValue([
            {
                id: "router-1",
                name: "Router",
                model: "TP-Link Archer AX53",
                connections: [
                    { ...connections[0], key: "white_list_1" },
                    { ...connections[1], key: "white_list_2" }
                ]
            }
        ]);

        await devicesFacade.update({ data });

        expect(logger.info).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "device.operation.completed",
                context: expect.stringContaining("Operation: update\noperationId: operation-1\nDuration:")
            })
        );
        expect(devicesService.update).toHaveBeenCalledWith({ clientTx: {}, id: data.id, data: { name: data.name } });
        expect(deviceOperationsFacade.create).toHaveBeenCalledWith({
            clientTx: {},
            operation: { device_id: data.id, type: "UPDATE", device_data: { name: data.name } },
            items: [
                { router_id: "router-1", action: "DEL", ctype: "LAN", key: "white_list_1" },
                { router_id: "router-1", action: "ADD", ctype: "LAN", key: "white_list_1" },
                { router_id: "router-1", action: "DEL", ctype: "WIFI", key: "white_list_2" },
                { router_id: "router-1", action: "ADD", ctype: "WIFI", key: "white_list_2" }
            ]
        });
        expect(routerAutomation).toHaveBeenCalled();
        const routerImpl = routerAutomation.mock.results[0].value;
        for (const [index, { mac }] of connections.entries()) {
            const key = `white_list_${index + 1}`;
            expect(routerImpl.delete).toHaveBeenNthCalledWith(index + 1, { key, mac });
            expect(routerImpl.create).toHaveBeenNthCalledWith(index + 1, { key, mac, name: data.name });
        }
    });

    it("deletes the device and synchronizes its router whitelist entries", async () => {
        vi.spyOn(devicesFacade, "getById").mockResolvedValue({
            id: "device-1",
            name: "Desktop",
            type: "CLIENT",
            connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]
        });
        devicesService.getRoutersByAllowedDevice.mockResolvedValue([
            {
                id: "router-1",
                name: "Router",
                model: "TP-Link Archer AX53",
                connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN", key: "white_list_1" }]
            }
        ]);
        devicesService.delete.mockResolvedValue({ id: "device-1" });
        dataVersionsFacade.getChanged.mockResolvedValue({ devices: "2", whitelist: "3" });

        await expect(devicesFacade.delete({ id: "device-1" })).resolves.toEqual({ id: "device-1" });
        expect(routerAutomation.mock.results[0].value.delete).toHaveBeenCalledWith({
            key: "white_list_1",
            mac: "AA:BB:CC:DD:EE:01"
        });
        expect(devicesService.delete).toHaveBeenCalledWith({ id: "device-1", clientTx: {} });
        expect(socketSessionsFacade.notify).toHaveBeenCalledWith({ versions: { devices: "2", whitelist: "3" } });
    });

    it("returns the device id without changing routers when no row was deleted", async () => {
        const mac = "AA:BB:CC:DD:EE:01";
        vi.spyOn(devicesFacade, "getById").mockResolvedValue({
            id: "device-1",
            name: "Desktop",
            type: "CLIENT",
            connections: [{ mac, ctype: "LAN" }]
        });
        devicesService.delete.mockResolvedValue(null);

        await expect(devicesFacade.delete({ id: "device-1" })).resolves.toEqual({ id: "device-1" });
        expect(routerAutomation).not.toHaveBeenCalled();
        expect(socketSessionsFacade.notify).not.toHaveBeenCalled();
    });

    it("blocks deletion of a router referenced by an interrupted operation", async () => {
        const id = "router-1";
        vi.spyOn(devicesFacade, "getById").mockResolvedValue({ id, name: "Router", type: "ROUTER", connections: [] });
        deviceOperationsFacade.getAll
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{ id: "operation-1", items: [{ router_id: id }] }]);

        await expect(devicesFacade.delete({ id })).rejects.toMatchObject({
            code: API_ERROR.deviceOperationInProgress,
            status: 409
        });
        expect(devicesService.delete).not.toHaveBeenCalled();
    });

    it("preserves the router error code when updating a whitelist entry fails", async () => {
        vi.spyOn(devicesFacade, "getById").mockResolvedValue({
            id: "device-1",
            name: "Old Name",
            type: "CLIENT",
            connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]
        });
        devicesService.update.mockResolvedValue({ id: "device-1", name: "New Name", type: "CLIENT" });
        devicesService.getRoutersByAllowedDevice.mockResolvedValue([
            {
                id: "router-1",
                name: "Router",
                model: "TP-Link Archer AX53",
                connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN", key: "key-1" }]
            }
        ]);
        routerAutomation.mockImplementationOnce(function RouterAutomation() {
            const automation = createRouterState();
            automation.create.mockRejectedValueOnce(
                new ApiError({ message: "Failed", apiError: API_ERROR.routerAddFailed })
            );
            return automation;
        });

        await expect(devicesFacade.update({ data: { id: "device-1", name: "New Name" } })).rejects.toMatchObject({
            code: API_ERROR.routerAddFailed
        });
        expect(routerAutomation.mock.results[0].value.create).toHaveBeenLastCalledWith({
            key: "key-1",
            mac: "AA:BB:CC:DD:EE:01",
            name: "Old Name"
        });
        expect(deviceOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
            id: "operation-1",
            status: "ROLLED_BACK"
        });
    });

    it.each([
        {
            error: new ApiError({ message: "Rollback failed", apiError: API_ERROR.routerAddFailed }),
            code: API_ERROR.routerRollbackFailed
        },
        { error: { code: API_ERROR.routerAddFailed }, code: API_ERROR.routerAddFailed },
        { error: Object.assign(new Error("Unexpected failure"), { code: "UNEXPECTED" }), code: "UNEXPECTED" }
    ])("should distinguish API errors while rolling back routers", async ({ error, code }) => {
        vi.spyOn(devicesFacade, "getById").mockResolvedValue({
            id: "device-1",
            name: "Desktop",
            type: "CLIENT",
            connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]
        });
        const connections = [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN", key: "key-1" }];
        devicesService.getRoutersByAllowedDevice.mockResolvedValue([
            { id: "router-1", name: "Router 1", model: "TP-Link Archer AX53", connections },
            { id: "router-2", name: "Router 2", model: "TP-Link Archer AX53", connections }
        ]);
        const firstRouter = createRouterState();
        firstRouter.create.mockRejectedValue(error);
        const secondRouter = createRouterState([{ ...connections[0], name: "Desktop" }]);
        secondRouter.delete.mockRejectedValue(new Error("Router failed"));
        routerAutomation.mockImplementationOnce(function RouterAutomation() {
            return firstRouter;
        });
        routerAutomation.mockImplementationOnce(function RouterAutomation() {
            return secondRouter;
        });

        const operation = devicesFacade.delete({ id: "device-1" });
        await expect(operation).rejects.toMatchObject({ code });
        if (!(error instanceof ApiError)) {
            await expect(operation).rejects.toBe(error);
        }
        expect(firstRouter.create).toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({
                message: "Router whitelist reconciliation failed",
                context: expect.stringContaining("Router: router-1")
            })
        );
        expect(devicesService.delete).not.toHaveBeenCalled();
        expect(socketSessionsFacade.notify).not.toHaveBeenCalled();
    });

    it("logs routers still awaiting recovery after a rollback fails", async () => {
        vi.spyOn(devicesFacade, "getById").mockResolvedValue({
            id: "device-1",
            name: "Desktop",
            type: "CLIENT",
            connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]
        });
        const connections = [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN", key: "key-1" }];
        devicesService.getRoutersByAllowedDevice.mockResolvedValue([
            { id: "router-1", name: "Router 1", model: "TP-Link Archer AX53", connections },
            { id: "router-2", name: "Router 2", model: "TP-Link Archer AX53", connections },
            { id: "router-3", name: "Router 3", model: "TP-Link Archer AX53", connections }
        ]);
        const firstRouter = createRouterState();
        firstRouter.create.mockRejectedValue(
            new ApiError({ message: "Rollback failed", apiError: API_ERROR.routerAddFailed })
        );
        const secondRouter = createRouterState();
        const thirdRouter = createRouterState([{ ...connections[0], name: "Desktop" }]);
        thirdRouter.delete.mockRejectedValue(
            new ApiError({ message: "Delete failed", apiError: API_ERROR.routerDeleteFailed })
        );
        routerAutomation.mockImplementationOnce(function RouterAutomation() {
            return firstRouter;
        });
        routerAutomation.mockImplementationOnce(function RouterAutomation() {
            return secondRouter;
        });
        routerAutomation.mockImplementationOnce(function RouterAutomation() {
            return thirdRouter;
        });

        await expect(devicesFacade.delete({ id: "device-1" })).rejects.toMatchObject({
            code: API_ERROR.routerRollbackFailed
        });
        expect(secondRouter.create).toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({
                message: "Router whitelist reconciliation failed",
                context: expect.stringContaining("Router: router-1")
            })
        );
    });

    it.each(["IN_PROGRESS", "COMPLETED", "unavailable"] as const)(
        "verifies the PostgreSQL result when the update COMMIT response fails and the status is %s",
        async (status) => {
            const id = "device-1";
            const mac = "AA:BB:CC:DD:EE:01";
            vi.spyOn(devicesFacade, "getById").mockResolvedValue({
                id,
                name: "Old Name",
                type: "CLIENT",
                connections: [{ mac, ctype: "LAN" }]
            });
            devicesService.getRoutersByAllowedDevice.mockResolvedValue([
                {
                    id: "router-1",
                    name: "Router",
                    model: "TP-Link Archer AX53",
                    connections: [{ mac, ctype: "LAN", key: null }]
                }
            ]);
            devicesService.update.mockImplementationOnce(async ({ clientTx }) => {
                expect(deviceOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
                    id: "operation-1",
                    status: "COMPLETED",
                    clientTx
                });
                return { id, name: "New Name", type: "CLIENT" };
            });
            failCommitAt = 2;
            if (status === "unavailable") {
                deviceOperationsFacade.getStatusForUpdate.mockRejectedValue(new Error("Database unavailable"));
            } else {
                deviceOperationsFacade.getStatusForUpdate.mockResolvedValue(status);
            }

            const result = devicesFacade.update({ data: { id, name: "New Name" } });
            if (status === "COMPLETED") {
                await expect(result).resolves.toMatchObject({ name: "New Name" });
                expect(socketSessionsFacade.notify).toHaveBeenCalledOnce();
            } else {
                await expect(result).rejects.toBe(commitError);
                expect(socketSessionsFacade.notify).not.toHaveBeenCalled();
            }

            const automation = routerAutomation.mock.results[0].value;
            if (status !== "IN_PROGRESS") {
                expect(automation.list).not.toHaveBeenCalled();
            }

            expect(deviceOperationsFacade.getStatusForUpdate).toHaveBeenCalledWith({ id: "operation-1", clientTx: {} });
            if (status === "IN_PROGRESS") {
                expect(automation.create).toHaveBeenLastCalledWith({ mac, key: null, name: "Old Name" });
                expect(deviceOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
                    id: "operation-1",
                    status: "ROLLED_BACK"
                });
            } else {
                expect(automation.create).toHaveBeenCalledExactlyOnceWith({ mac, key: null, name: "New Name" });
                expect(deviceOperationsFacade.updateStatus).not.toHaveBeenCalledWith({
                    id: "operation-1",
                    status: "FAILED"
                });
            }
        }
    );

    it("treats a cascaded journal row as a confirmed delete after a lost COMMIT response", async () => {
        const id = "device-1";
        const mac = "AA:BB:CC:DD:EE:01";
        vi.spyOn(devicesFacade, "getById").mockResolvedValue({ id, name: "Desktop", type: "CLIENT", connections: [] });
        devicesService.getRoutersByAllowedDevice.mockResolvedValue([
            { id: "router-1", model: "TP-Link Archer AX53", connections: [{ mac, key: null, ctype: "LAN" }] }
        ]);
        devicesService.delete.mockImplementationOnce(async ({ clientTx }) => {
            expect(deviceOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
                id: "operation-1",
                status: "COMPLETED",
                clientTx
            });
            return { id };
        });
        deviceOperationsFacade.getStatusForUpdate.mockResolvedValue(null);
        failCommitAt = 2;

        await expect(devicesFacade.delete({ id })).resolves.toEqual({ id });
        const automation = routerAutomation.mock.results[0].value;
        expect(automation.list).not.toHaveBeenCalled();
        expect(automation.create).not.toHaveBeenCalled();
        expect(socketSessionsFacade.notify).toHaveBeenCalledOnce();
    });

    it.each([
        { type: "UPDATE", status: "IN_PROGRESS", itemStatus: "IN_PROGRESS", observation: "applied" },
        { type: "UPDATE", status: "IN_PROGRESS", itemStatus: "IN_PROGRESS", observation: "manual rename" },
        { type: "UPDATE", status: "IN_PROGRESS", itemStatus: "COMPLETED", observation: "applied" },
        { type: "UPDATE", status: "IN_PROGRESS", itemStatus: "PENDING", observation: "missing" },
        { type: "UPDATE", status: "PENDING", itemStatus: "PENDING", observation: "old entry present" },
        { type: "UPDATE", status: "IN_PROGRESS", itemStatus: "IN_PROGRESS", observation: "unavailable" },
        { type: "DELETE", status: "IN_PROGRESS", itemStatus: "IN_PROGRESS", observation: "applied" }
    ])(
        "resumes a $status $type when the router state is $observation",
        async ({ type, status, itemStatus, observation }) => {
            const id = "device-1";
            const oldMac = "AA:BB:CC:DD:EE:01";
            const newMac = "AA:BB:CC:DD:EE:02";
            const key = "white_list_1";
            const previous = { mac: oldMac, ctype: "LAN" };
            const target = { mac: newMac, ctype: "LAN" };
            const device_data = { name: "New Name", ip: "192.168.1.50", connections: [target] };
            const oldItem = {
                id: "remove-old",
                operation_id: "operation-1",
                router_id: "router-1",
                action: "DEL",
                ctype: "LAN",
                key,
                position: 0,
                status: type === "DELETE" || status === "PENDING" ? itemStatus : "COMPLETED"
            };
            const items =
                type === "DELETE"
                    ? [oldItem]
                    : [oldItem, { ...oldItem, id: "add-new", action: "ADD", position: 1, status: itemStatus }];
            deviceOperationsFacade.getAll.mockResolvedValue([
                { id: "operation-1", device_id: id, type, device_data: type === "UPDATE" ? device_data : null, items }
            ]);
            deviceOperationsFacade.getStatusForUpdate.mockResolvedValue(status);
            devicesService.getById.mockResolvedValue({ id, name: "Old Name", type: "CLIENT" });
            devicesService.getRoutersByAllowedDevice.mockResolvedValue([
                { id: "router-1", model: "TP-Link TL-WDR5620 Gigabit Edition", connections: [{ ...previous, key }] }
            ]);
            connectionsFacade.getByDevices.mockResolvedValue(new Map([[id, [previous]]]));
            devicesService.update.mockResolvedValue({ id, name: "New Name", type: "CLIENT" });
            devicesService.delete.mockResolvedValue({ id });

            const entry = { mac: newMac, name: "New Name", key };
            const entries = type === "UPDATE" && observation === "applied" ? [entry] : [];
            if (observation === "old entry present") {
                entries.push({ mac: oldMac, name: "Old Name", key });
            }

            if (observation === "manual rename") {
                entries.push({ ...entry, name: "Manual Name" });
            }

            const automation = createRouterState(entries);
            if (observation === "unavailable") {
                automation.list.mockRejectedValue(
                    new ApiError({ message: "Cannot read router", apiError: API_ERROR.routerListFailed })
                );
            }

            routerAutomation.mockImplementationOnce(function RouterAutomation() {
                return automation;
            });

            await devicesFacade.recoverOperations();

            expect(deviceOperationsFacade.create).not.toHaveBeenCalled();
            if (observation === "old entry present") {
                expect(automation.delete).toHaveBeenCalledExactlyOnceWith({ mac: oldMac, key });
                expect(automation.delete).toHaveBeenCalledBefore(automation.create);
                expect(deviceOperationsFacade.updateItemStatus).toHaveBeenCalledWith({
                    id: "remove-old",
                    status: "COMPLETED"
                });
            } else {
                expect(automation.delete).toHaveBeenCalledTimes(Number(observation === "manual rename"));
            }

            if (observation === "manual rename") {
                expect(automation.delete).toHaveBeenCalledWith({ mac: newMac, key });
                expect(automation.delete).toHaveBeenCalledBefore(automation.create);
            }

            if (observation === "unavailable") {
                expect(automation.create).not.toHaveBeenCalled();
                expect(devicesService.update).not.toHaveBeenCalled();
                expect(devicesService.delete).not.toHaveBeenCalled();
                expect(socketSessionsFacade.notify).not.toHaveBeenCalled();
                expect(deviceOperationsFacade.updateStatus).toHaveBeenCalledWith({
                    id: "operation-1",
                    status: "ROLLING_BACK"
                });
                expect(deviceOperationsFacade.updateItemStatus).toHaveBeenCalledWith({
                    id: "add-new",
                    status: "FAILED"
                });
                expect(deviceOperationsFacade.updateItemStatus).toHaveBeenCalledWith({
                    id: "remove-old",
                    status: "FAILED"
                });
                expect(deviceOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
                    id: "operation-1",
                    status: "FAILED"
                });
                return;
            }

            expect(deviceOperationsFacade.updateStatus).not.toHaveBeenCalledWith(
                expect.objectContaining({ status: "ROLLING_BACK" })
            );
            if (["missing", "old entry present", "manual rename"].includes(observation)) {
                expect(automation.create).toHaveBeenCalledExactlyOnceWith(entry);
                expect(automation.list).toHaveBeenCalledTimes(observation === "old entry present" ? 2 : 1);
                if (itemStatus === "PENDING") {
                    expect(deviceOperationsFacade.updateItemStatus).toHaveBeenCalledWith({
                        id: "add-new",
                        status: "IN_PROGRESS"
                    });
                }
            } else {
                expect(automation.create).not.toHaveBeenCalled();
                expect(automation.list).toHaveBeenCalledTimes(itemStatus === "COMPLETED" ? 0 : 1);
            }

            if (observation === "manual rename") {
                expect(logger.warn).not.toHaveBeenCalled();
                expect(deviceOperationsFacade.updateItemStatus).toHaveBeenCalledWith({
                    id: "add-new",
                    status: "COMPLETED"
                });
            }

            if (type === "UPDATE") {
                expect(devicesService.update).toHaveBeenCalledWith({
                    clientTx: {},
                    id,
                    data: { name: device_data.name, ip: device_data.ip }
                });
                expect(connectionsFacade.update).toHaveBeenCalledWith({
                    clientTx: {},
                    deviceId: id,
                    connections: [target],
                    oldConnections: [previous]
                });
            } else {
                expect(devicesService.delete).toHaveBeenCalledExactlyOnceWith({ id, clientTx: {} });
            }

            expect(deviceOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
                id: "operation-1",
                status: "COMPLETED",
                clientTx: {}
            });
            expect(socketSessionsFacade.notify).toHaveBeenCalledOnce();
        }
    );

    it.each([
        "replacement present",
        "rename applied",
        "already restored",
        "manual rename",
        "list failure",
        "write unconfirmed"
    ])("reconciles an interrupted operation when the router reports %s", async (scenario) => {
        const { updateItemStatus } = deviceOperationsFacade;
        const mac = "AA:BB:CC:DD:EE:01";
        const sameMac = ["rename applied", "already restored", "manual rename"].includes(scenario);
        const newMac = sameMac ? mac : "AA:BB:CC:DD:EE:02";
        const common = { operation_id: "operation-1", router_id: "router-1", ctype: "LAN", key: "white_list_1" };
        deviceOperationsFacade.getAll.mockResolvedValue([
            {
                id: "operation-1",
                device_id: "device-1",
                type: "UPDATE",
                device_data: { name: "New Name", connections: [{ ctype: "LAN", mac: newMac }] },
                items: [
                    { ...common, id: "item-0", action: "DEL", position: 0, status: "COMPLETED" },
                    { ...common, id: "item-1", action: "ADD", position: 1, status: "IN_PROGRESS" },
                    { ...common, id: "item-2", action: "ADD", position: 2, status: "PENDING" }
                ]
            },
            { id: "operation-2", device_id: "device-2", type: "CREATE", items: [] }
        ]);
        deviceOperationsFacade.getStatusForUpdate.mockResolvedValue("ROLLING_BACK");
        devicesService.getById.mockResolvedValue({ name: "Old Name" });
        const names: Record<string, string> = { "already restored": "Old Name", "manual rename": "Manual Name" };
        const entry = { mac: newMac, key: common.key, name: names[scenario] ?? "New Name" };
        const automation = createRouterState([entry]);
        const readError = new Error("Cannot read router");
        if (scenario === "list failure") {
            automation.list.mockRejectedValue(readError);
        }

        if (scenario === "write unconfirmed") {
            automation.delete.mockRejectedValue(
                new ApiError({
                    message: "No se pudo confirmar el borrado en el router",
                    apiError: API_ERROR.routerDeleteFailed
                })
            );
        }

        routerAutomation.mockImplementationOnce(function RouterAutomation() {
            return automation;
        });
        devicesService.getRoutersByAllowedDevice.mockResolvedValue([
            {
                id: "router-1",
                model: "TP-Link TL-WDR5620 Gigabit Edition",
                connections: [{ mac, ctype: "LAN", key: common.key }]
            }
        ]);

        await devicesFacade.recoverOperations();

        const restored = ["replacement present", "rename applied", "manual rename"].includes(scenario);
        if (restored) {
            expect(automation.delete).toHaveBeenCalledExactlyOnceWith({ mac: newMac, key: common.key });
            expect(automation.create).toHaveBeenCalledExactlyOnceWith({ mac, key: common.key, name: "Old Name" });
        } else {
            expect(automation.create).not.toHaveBeenCalled();
        }

        if (["already restored", "list failure"].includes(scenario)) {
            expect(automation.delete).not.toHaveBeenCalled();
        }

        if (scenario === "manual rename") {
            await expect(automation.list()).resolves.toEqual([{ ...entry, name: "Old Name" }]);
            expect(logger.warn).not.toHaveBeenCalled();
        }

        const resolved = restored || scenario === "already restored";
        expect(updateItemStatus.mock.calls.map(([params]) => params)).toEqual([
            { id: "item-1", status: "ROLLING_BACK" },
            { id: "item-1", status: resolved ? "ROLLED_BACK" : "FAILED" },
            { id: "item-0", status: "ROLLING_BACK" },
            { id: "item-0", status: resolved ? "ROLLED_BACK" : "FAILED" }
        ]);
        if (!resolved) {
            expect(logger.warn).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: "Router whitelist reconciliation failed",
                    context: expect.stringContaining(`Router: router-1\nMAC: ${newMac}\nKey: ${common.key}`)
                })
            );
        }

        expect(deviceOperationsFacade.updateStatus).toHaveBeenLastCalledWith({
            id: "operation-1",
            status: resolved ? "ROLLED_BACK" : "FAILED"
        });
        expect(devicesService.getById).toHaveBeenCalledExactlyOnceWith({ id: "device-1" });
    });
});
