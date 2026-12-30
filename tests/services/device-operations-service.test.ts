import { DatabaseError } from "pg-protocol";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => ({ error: vi.fn() }) } }));

import DefaultDeviceOperationsService from "../../src/services/impl/default-device-operations-service.js";
import PostgresErrors from "../../src/utils/error/postgres/postgres-errors.js";

const OPERATION = { device_id: "device-1", type: "UPDATE", device_data: null } as const;

function setup(error: Error) {
    const deviceOperationsModel = {
        getById: vi.fn(),
        getAll: vi.fn(),
        getStatusForUpdate: vi.fn(),
        insert: vi.fn().mockRejectedValue(error),
        updateStatus: vi.fn().mockRejectedValue(error)
    };
    return new DefaultDeviceOperationsService({ deviceOperationsModel, entityError: PostgresErrors.deviceOperations });
}

describe("DeviceOperationsService", () => {
    it("translates the active operation constraint when inserting or reactivating an operation", async () => {
        const error = Object.assign(new DatabaseError("active operation", 0, "error"), {
            code: "23505",
            constraint: "device_operations_active_device_unique_idx"
        });
        const service = setup(error);
        await expect(service.insert({ clientTx: {}, operation: OPERATION })).rejects.toMatchObject({
            code: "DEVICE_OPERATION_IN_PROGRESS",
            status: 409,
            cause: error
        });
        await expect(service.updateStatus({ id: "operation-1", status: "PENDING" })).rejects.toMatchObject({
            code: "DEVICE_OPERATION_IN_PROGRESS",
            status: 409,
            cause: error
        });
    });

    it("propagates internal persistence failures without converting them to a device conflict", async () => {
        const error = Object.assign(new DatabaseError("duplicate identifier", 0, "error"), {
            code: "23505",
            constraint: "device_operations_pk"
        });
        const service = setup(error);
        await expect(service.insert({ clientTx: {}, operation: OPERATION })).rejects.toBe(error);
        await expect(service.updateStatus({ id: "operation-1", status: "PENDING" })).rejects.toBe(error);
    });
});
