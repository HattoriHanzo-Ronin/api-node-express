import { beforeEach, describe, expect, it, vi } from "vitest";
import DevicesFacade from "../../src/facades/impl/default-devices-facade.js";
import DevicesMapper from "../../src/mappers/impl/default-devices-mapper.js";
import type { DevicesFacadeDependencies } from "../../src/types/devices/default-devices-facade.js";
import type { CreateDevice } from "../../src/types/devices/devices-facade.js";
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
const createRouterAutomationMock = () =>
    vi.fn(function RouterAutomation() {
        return { delete: vi.fn(), create: vi.fn() };
    });
const createRouterCpanelMock = () => ({ create: vi.fn(), navigate: vi.fn(), close: vi.fn() });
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
    const tx = async <Result>(cb: (clientTx: object) => Result | Promise<Result>): Promise<Result> => cb({});

    beforeEach(() => {
        vi.clearAllMocks();
        devicesService = createDevicesServiceMock();
        dataVersionsFacade = createDataVersionsMock();
        devicesMapper = createDevicesMapperMock();
        connectionsFacade = createConnectionsFacadeMock();
        routerAutomation = createRouterAutomationMock();
        routerCpanel = createRouterCpanelMock();
        socketSessionsFacade = createSocketSessionsMock();
        devicesFacade = new DevicesFacade({
            devicesService,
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
        ["allowed", "getAllowedDevices"],
        ["not allowed", "getNotAllowedDevices"]
    ] as const)("should return %s devices mapped with their connections", async (_, method) => {
        const rows = [{ id: "device-1", name: "Desktop", type: "CLIENT", ctype: "LAN", mac: "AA:BB:CC:DD:EE:01" }];
        devicesService[method].mockResolvedValue(rows);
        devicesFacade = new DevicesFacade({
            devicesService,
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

    it("should synchronize router whitelist when updating a device name", async () => {
        const data = { id: "device-1", name: "New Name" };
        vi.spyOn(devicesFacade, "getById")
            .mockResolvedValueOnce({
                id: "device-1",
                name: "Old Name",
                type: "CLIENT",
                connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]
            })
            .mockResolvedValueOnce({
                id: "device-1",
                name: "New Name",
                type: "CLIENT",
                connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN" }]
            });
        devicesService.update.mockResolvedValue({ id: "device-1", name: "New Name", type: "CLIENT" });
        devicesService.getRoutersByAllowedDevice.mockResolvedValue([
            {
                id: "router-1",
                name: "Router",
                model: "TP-Link Archer AX53",
                connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN", key: "white_list_1" }]
            }
        ]);

        await devicesFacade.update({ data });

        expect(devicesService.update).toHaveBeenCalledWith({ clientTx: {}, id: data.id, data: { name: data.name } });
        expect(routerAutomation).toHaveBeenCalled();
        const routerImpl = routerAutomation.mock.results[0].value;
        expect(routerImpl.delete).toHaveBeenCalledWith({ key: "white_list_1", mac: "AA:BB:CC:DD:EE:01" });
        expect(routerImpl.create).toHaveBeenCalledWith({
            key: "white_list_1",
            mac: "AA:BB:CC:DD:EE:01",
            name: data.name
        });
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
        devicesService.getRoutersByAllowedDevice.mockResolvedValue([
            { id: "router-1", name: "Router", connections: [{ mac, ctype: "LAN", key: "white_list_1" }] }
        ]);
        devicesService.delete.mockResolvedValue(null);

        await expect(devicesFacade.delete({ id: "device-1" })).resolves.toEqual({ id: "device-1" });
        expect(routerAutomation).not.toHaveBeenCalled();
        expect(socketSessionsFacade.notify).not.toHaveBeenCalled();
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
            { id: "router-1", name: "Router", connections: [{ mac: "AA:BB:CC:DD:EE:01", ctype: "LAN", key: "key-1" }] }
        ]);
        routerAutomation.mockImplementationOnce(function RouterAutomation() {
            return {
                delete: vi.fn().mockResolvedValue(undefined),
                create: vi
                    .fn()
                    .mockRejectedValue(new ApiError({ message: "Failed", apiError: API_ERROR.routerAddFailed }))
            };
        });

        await expect(devicesFacade.update({ data: { id: "device-1", name: "New Name" } })).rejects.toMatchObject({
            code: API_ERROR.routerAddFailed
        });
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({
                context: "Router: router-1\nDevice: device-1\nOther affected routers: none"
            })
        );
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
            { id: "router-1", name: "Router 1", connections },
            { id: "router-2", name: "Router 2", connections }
        ]);
        const firstRouter = { delete: vi.fn().mockResolvedValue(undefined), create: vi.fn().mockRejectedValue(error) };
        const secondRouter = { delete: vi.fn().mockRejectedValue(new Error("Router failed")), create: vi.fn() };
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
                message: "Router whitelist rollback failed",
                context: "Router: router-1\nDevice: device-1\nOther affected routers: none"
            })
        );
        expect(devicesService.delete).toHaveBeenCalledWith({ id: "device-1", clientTx: {} });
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
            { id: "router-1", name: "Router 1", connections },
            { id: "router-2", name: "Router 2", connections },
            { id: "router-3", name: "Router 3", connections }
        ]);
        const firstRouter = {
            delete: vi.fn().mockResolvedValue(undefined),
            create: vi
                .fn()
                .mockRejectedValue(new ApiError({ message: "Rollback failed", apiError: API_ERROR.routerAddFailed }))
        };
        const secondRouter = { delete: vi.fn().mockResolvedValue(undefined), create: vi.fn() };
        const thirdRouter = {
            delete: vi
                .fn()
                .mockRejectedValue(new ApiError({ message: "Delete failed", apiError: API_ERROR.routerDeleteFailed })),
            create: vi.fn()
        };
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
        expect(secondRouter.create).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({
                message: "Router whitelist rollback failed",
                context: "Router: router-1\nDevice: device-1\nOther affected routers: Router 2"
            })
        );
    });
});
