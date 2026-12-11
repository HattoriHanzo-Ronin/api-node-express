import { describe, expect, it, vi } from "vitest";
import DefaultDeviceOperationsModel from "../../../../../src/models/impl/postgres/device-operations/default-device-operations-model.js";

const CLIENT = vi.hoisted(() => ({ any: vi.fn().mockResolvedValue([]) }));
vi.mock("../../../../../src/utils/connection/postgres/postgres-client.js", () => ({
    default: { getClient: () => CLIENT }
}));
vi.mock("../../../../../src/models/impl/postgres/device-operations/columns.js", () => ({
    DEVICE_OPERATIONS_COLUMNS: {}
}));

describe("DeviceOperationsModel", () => {
    it("filters by the failed item on the requested router before paginating the operations", async () => {
        await DefaultDeviceOperationsModel.getAll({
            deviceId: "device-1",
            type: "UPDATE",
            statuses: ["FAILED"],
            routerId: "router-1",
            failedItemsOnly: true,
            pagination: { page: 2, pageSize: 10 }
        });
        expect(CLIENT.any).toHaveBeenCalledExactlyOnceWith(
            'select * from device_operations where "device_id" = $1 and "status" in ($2:csv) and "type" = $3 ' +
                "and exists (select 1 from device_operation_items where operation_id = device_operations.id " +
                "and router_id = $4 and status = $5) order by created_at desc, id desc limit $6 offset $7",
            ["device-1", ["FAILED"], "UPDATE", "router-1", "FAILED", 11, 10]
        );
    });
});
