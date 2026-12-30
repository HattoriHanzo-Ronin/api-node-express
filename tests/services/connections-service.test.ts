import { DatabaseError } from "pg-protocol";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/logger/logger.js", () => {
    return {
        default: { getLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }
    };
});
import ConnectionsService from "../../src/services/impl/default-connections-service.js";
import type { Connection, ConnectionData } from "../../src/types/connections/connections-model.js";
import PostgresErrors from "../../src/utils/error/postgres/postgres-errors.js";

describe("ConnectionsService getByDevices", () => {
    it("should return device connections", async () => {
        const { connectionsModel, connectionsService } = setup();
        const connections = [connection()];
        connectionsModel.getByDevices.mockResolvedValue(connections);
        await expect(connectionsService.getByDevices({ devicesId: ["device-1"] })).resolves.toEqual(connections);
        expect(connectionsModel.getByDevices).toHaveBeenCalledWith({ devicesId: ["device-1"] });
    });
});

describe("ConnectionsService createMany", () => {
    it("should create device connections", async () => {
        const { connectionsModel, connectionsService } = setup();
        const createdConnections = [connection()];
        const connections = createdConnections;
        connectionsModel.insertMany.mockResolvedValue(createdConnections);
        const result = connectionsService.createMany({ clientTx: {}, connections });
        await expect(result).resolves.toEqual(createdConnections);
        expect(connectionsModel.insertMany).toHaveBeenCalledWith({ clientTx: {}, connections: createdConnections });
    });

    it("should fail if connections are not defined", async () => {
        const { connectionsService } = setup();
        await expect(
            connectionsService.createMany({ clientTx: {}, connections: undefined as unknown as Connection[] })
        ).rejects.toMatchObject({
            code: "CONNECTION_REQUIRED"
        });
    });

    it("should wrap non-API errors even when their code matches the validation error", async () => {
        const { connectionsModel, connectionsService } = setup();
        connectionsModel.insertMany.mockRejectedValue(
            Object.assign(new Error("database error"), { code: "CONNECTION_REQUIRED" })
        );
        await expect(connectionsService.createMany(createParams())).rejects.toMatchObject({
            code: "CONNECTION_CREATE_FAILED"
        });
    });

    it("should translate duplicated mac errors", async () => {
        const { connectionsModel, connectionsService } = setup();
        const error = Object.assign(new DatabaseError("duplicate", 0, "error"), {
            code: "23505",
            constraint: "connections_mac_unique"
        });
        connectionsModel.insertMany.mockRejectedValue(error);
        await expect(connectionsService.createMany(createParams())).rejects.toMatchObject({
            code: "CONNECTION_MAC_ALREADY_EXISTS"
        });
    });
});

describe("ConnectionsService update operations", () => {
    it("should return empty result when connections do not change", async () => {
        const { connectionsModel, connectionsService } = setup();
        const connections = [connection()];
        const params = updateParams({ connections, oldConnections: connections });
        await expect(connectionsService.update(params)).resolves.toEqual({});
        expect(connectionsModel.deleteMany).not.toHaveBeenCalled();
        expect(connectionsModel.insertMany).not.toHaveBeenCalled();
        expect(connectionsModel.updateMany).not.toHaveBeenCalled();
    });

    it("should delete removed connection ctypes", async () => {
        const { connectionsModel, connectionsService } = setup();
        const connections = [connection()];
        const oldConnections = [...connections, connection({ mac: "AA:BB:CC:DD:EE:02", ctype: "WIFI" })];
        const deletedConnections = [connection({ mac: "AA:BB:CC:DD:EE:02", ctype: "WIFI" })];
        connectionsModel.deleteMany.mockResolvedValue(deletedConnections);
        await expect(connectionsService.update(updateParams({ connections, oldConnections }))).resolves.toEqual({
            deletedConnections
        });
        expect(connectionsModel.deleteMany).toHaveBeenCalledWith({ clientTx: {}, macs: ["AA:BB:CC:DD:EE:02"] });
    });

    it("should create new connection ctypes", async () => {
        const { connectionsModel, connectionsService } = setup();
        const oldConnections = [connection()];
        const connections = [...oldConnections, connection({ mac: "AA:BB:CC:DD:EE:02", ctype: "WIFI" })];
        const createdConnections = [connection({ mac: "AA:BB:CC:DD:EE:02", ctype: "WIFI" })];
        connectionsModel.insertMany.mockResolvedValue(createdConnections);
        await expect(connectionsService.update(updateParams({ connections, oldConnections }))).resolves.toEqual({
            createdConnections
        });
        expect(connectionsModel.insertMany).toHaveBeenCalledWith({ clientTx: {}, connections: [connections[1]] });
    });

    it("should update changed connection macs", async () => {
        const { connectionsModel, connectionsService } = setup();
        const oldConnections = [connection()];
        const connections = [connection({ mac: "AA:BB:CC:DD:EE:02" })];
        const updatedConnections = [connection({ mac: "AA:BB:CC:DD:EE:02" })];
        connectionsModel.updateMany.mockResolvedValue(updatedConnections);
        await expect(connectionsService.update(updateParams({ connections, oldConnections }))).resolves.toEqual({
            updatedConnections
        });
        expect(connectionsModel.updateMany).toHaveBeenCalledWith({ clientTx: {}, connections });
    });
});

describe("ConnectionsService update combined operations and errors", () => {
    it("should execute delete, create and update operations when all connection groups change", async () => {
        const { connectionsModel, connectionsService } = setup();
        const oldConnections = [connection(), connection({ mac: "AA:BB:CC:DD:EE:02", ctype: "WIFI" })];
        const connections = [
            connection({ mac: "AA:BB:CC:DD:EE:03" }),
            connection({ mac: "AA:BB:CC:DD:EE:04", ctype: "WAN" })
        ];
        const deletedConnections = [connection({ mac: "AA:BB:CC:DD:EE:02", ctype: "WIFI" })];
        const createdConnections = [connection({ mac: "AA:BB:CC:DD:EE:04", ctype: "WAN" })];
        const updatedConnections = [connection({ mac: "AA:BB:CC:DD:EE:03", ctype: "LAN" })];
        connectionsModel.deleteMany.mockResolvedValue(deletedConnections);
        connectionsModel.insertMany.mockResolvedValue(createdConnections);
        connectionsModel.updateMany.mockResolvedValue(updatedConnections);
        await expect(connectionsService.update(updateParams({ connections, oldConnections }))).resolves.toEqual({
            deletedConnections,
            createdConnections,
            updatedConnections
        });
    });

    it("should translate duplicated mac errors", async () => {
        const { connectionsModel, connectionsService } = setup();
        const error = Object.assign(new DatabaseError("duplicate", 0, "error"), {
            code: "23505",
            constraint: "connections_mac_unique"
        });
        connectionsModel.updateMany.mockRejectedValue(error);
        await expect(connectionsService.update(updateParams())).rejects.toMatchObject({
            code: "CONNECTION_MAC_ALREADY_EXISTS"
        });
    });

    it("should translate unexpected update errors", async () => {
        const { connectionsModel, connectionsService } = setup();
        connectionsModel.updateMany.mockRejectedValue(new Error("database error"));
        await expect(connectionsService.update(updateParams())).rejects.toMatchObject({
            code: "CONNECTION_UPDATE_FAILED"
        });
    });
});

function setup() {
    const connectionsModel = { getByDevices: vi.fn(), insertMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() };
    return {
        connectionsModel,
        connectionsService: new ConnectionsService({ connectionsModel, entityError: PostgresErrors.connections })
    };
}

function connection({ mac = "AA:BB:CC:DD:EE:01", ctype = "LAN" }: Partial<ConnectionData> = {}): Connection {
    return { device_id: "device-1", mac, ctype };
}

function createParams() {
    return { clientTx: {}, connections: [connection()] };
}

function updateParams({
    connections,
    oldConnections
}: { connections?: Connection[]; oldConnections?: Connection[] } = {}) {
    return {
        clientTx: {},
        connections: connections ?? [connection({ mac: "AA:BB:CC:DD:EE:02" })],
        oldConnections: oldConnections ?? [connection()]
    };
}
