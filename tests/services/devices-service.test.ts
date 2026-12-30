import { DatabaseError } from "pg-protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/logger/logger.js", () => {
    return {
        default: { getLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }
    };
});
import DevicesService from "../../src/services/impl/default-devices-service.js";
import type { DeviceInsert } from "../../src/types/devices/devices-model.js";
import PostgresErrors from "../../src/utils/error/postgres/postgres-errors.js";

const createDevicesModelMock = () => {
    return {
        getAll: vi.fn(),
        getById: vi.fn(),
        getAllowedDevices: vi.fn(),
        getNotAllowedDevices: vi.fn(),
        getRoutersByAllowedDevice: vi.fn(),
        insert: vi.fn(),
        update: vi.fn(),
        delete: vi.fn()
    };
};

describe("DevicesService", () => {
    let devicesModel: ReturnType<typeof createDevicesModelMock>;
    let devicesService: DevicesService<object>;

    beforeEach(() => {
        devicesModel = createDevicesModelMock();
        devicesService = new DevicesService({ devicesModel, entityError: PostgresErrors.devices });
    });

    describe("getAll", () => {
        it("should return device list", async () => {
            const devices = [{ id: "device-1" }];
            devicesModel.getAll.mockResolvedValue(devices);
            await expect(devicesService.getAll()).resolves.toEqual(devices);
            expect(devicesModel.getAll).toHaveBeenCalled();
        });
    });

    describe("getById", () => {
        it("should return device by id", async () => {
            const device = { id: "device-1", name: "Desktop" };
            devicesModel.getById.mockResolvedValue(device);
            await expect(devicesService.getById({ id: "device-1" })).resolves.toEqual(device);
            expect(devicesModel.getById).toHaveBeenCalledWith({ id: "device-1" });
        });

        it("should fail if device does not exist", async () => {
            devicesModel.getById.mockResolvedValue(null);
            await expect(devicesService.getById({ id: "missing" })).rejects.toThrow("El dispositivo no existe");
        });
    });

    describe("getAllowedDevices", () => {
        it("should return allowed device rows", async () => {
            const rows = [{ id: "device-1", name: "Desktop", type: "CLIENT", ctype: "LAN", mac: "AA:BB:CC:DD:EE:01" }];
            devicesModel.getAllowedDevices.mockResolvedValue(rows);
            await expect(devicesService.getAllowedDevices({ routerId: "router-1" })).resolves.toEqual(rows);
            expect(devicesModel.getAllowedDevices).toHaveBeenCalledWith({ routerId: "router-1" });
        });
    });

    describe("getNotAllowedDevices", () => {
        it("should return not allowed device rows", async () => {
            const rows = [{ id: "device-1", name: "Desktop", type: "CLIENT", ctype: "WIFI", mac: "AA:BB:CC:DD:EE:02" }];
            devicesModel.getNotAllowedDevices.mockResolvedValue(rows);
            await expect(devicesService.getNotAllowedDevices({ routerId: "router-1" })).resolves.toEqual(rows);
            expect(devicesModel.getNotAllowedDevices).toHaveBeenCalledWith({ routerId: "router-1" });
        });
    });

    describe("getRoutersByAllowedDevice", () => {
        it("should return persistence router rows", async () => {
            const rows = [
                {
                    id: "router-1",
                    name: "Router",
                    model: "TP-Link Archer AX53",
                    ctype: "LAN",
                    mac: "AA:BB:CC:DD:EE:01",
                    key: "white_list_1"
                },
                {
                    id: "router-1",
                    name: "Router",
                    model: "TP-Link Archer AX53",
                    ctype: "WIFI",
                    mac: "AA:BB:CC:DD:EE:02",
                    key: "white_list_2"
                }
            ];
            devicesModel.getRoutersByAllowedDevice.mockResolvedValue(rows);
            await expect(devicesService.getRoutersByAllowedDevice({ allowedDeviceId: "device-1" })).resolves.toEqual(
                rows
            );
        });
    });

    describe("create", () => {
        it("should create device", async () => {
            const device: DeviceInsert = {
                name: "Desktop",
                type: "CLIENT",
                model: null,
                ip: null,
                ssid: null,
                wifi_pass: null,
                admin_pass: null,
                mac_filter: null
            };
            devicesModel.insert.mockResolvedValue(device);
            await expect(devicesService.create({ clientTx: {}, device })).resolves.toEqual(device);
            expect(devicesModel.insert).toHaveBeenCalledWith({ clientTx: {}, device });
        });

        it("should translate duplicated device name errors", async () => {
            const error = Object.assign(new DatabaseError("duplicate", 0, "error"), {
                code: "23505",
                constraint: "devices_name_unique"
            });
            devicesModel.insert.mockRejectedValue(error);
            await expect(devicesService.create({ clientTx: {}, device: {} as DeviceInsert })).rejects.toMatchObject({
                code: "DEVICE_NAME_ALREADY_EXISTS"
            });
        });
    });

    describe("update", () => {
        it("should update and validate the returned device", async () => {
            const id = "550e8400-e29b-41d4-a716-446655440000";
            const data = { name: "Desktop Updated" };
            const device = { id, name: "Desktop Updated", type: "CLIENT" };
            devicesModel.update.mockResolvedValue(device);
            await expect(devicesService.update({ clientTx: {}, id, data })).resolves.toMatchObject(device);
            expect(devicesModel.update).toHaveBeenCalledWith({ clientTx: {}, id, data });
        });

        it("should translate duplicated device ip errors", async () => {
            const error = Object.assign(new DatabaseError("duplicate", 0, "error"), {
                code: "23505",
                constraint: "devices_ip_unique"
            });
            devicesModel.update.mockRejectedValue(error);
            await expect(
                devicesService.update({ clientTx: {}, id: "device-1", data: { ip: "192.168.1.10" } })
            ).rejects.toMatchObject({ code: "DEVICE_IP_ALREADY_IN_USE" });
        });

        it("should fail when update data is empty", async () => {
            await expect(devicesService.update({ clientTx: {}, id: "device-1", data: {} })).rejects.toMatchObject({
                code: "DEVICE_EMPTY_UPDATE",
                status: 400
            });
            expect(devicesModel.update).not.toHaveBeenCalled();
        });

        it("should reject a missing device returned by an update", async () => {
            devicesModel.update.mockResolvedValue(null);
            await expect(
                devicesService.update({ clientTx: {}, id: "device-1", data: { name: "Desktop" } })
            ).rejects.toMatchObject({ code: "VALIDATION_FAILED", status: 400 });
        });
    });

    it.each(["update", "delete"] as const)("translates the active operation trigger on %s", async (method) => {
        const error = Object.assign(new DatabaseError("active operation", 0, "error"), {
            code: "23503",
            constraint: "devices_active_operations_fk"
        });
        devicesModel[method].mockRejectedValue(error);
        const result =
            method === "update"
                ? devicesService.update({ clientTx: {}, id: "device-1", data: { name: "Updated" } })
                : devicesService.delete({ id: "device-1" });
        await expect(result).rejects.toMatchObject({
            code: "DEVICE_OPERATION_IN_PROGRESS",
            status: 409,
            cause: error
        });
    });

    describe("delete", () => {
        it("should delete device", async () => {
            devicesModel.delete.mockResolvedValue({ id: "device-1" });
            await expect(devicesService.delete({ id: "device-1" })).resolves.toEqual({ id: "device-1" });
            expect(devicesModel.delete).toHaveBeenCalledWith({ id: "device-1" });
        });
    });
});
