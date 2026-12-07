import { describe, expect, it, vi } from "vitest";
import pgPromise from "pg-promise";
import DefaultWhitelistModel from "../../../../../src/models/impl/postgres/whitelist/default-whitelist-model.js";

const CLIENT = vi.hoisted(() => ({ any: vi.fn() }));
vi.mock("../../../../../src/utils/connection/postgres/postgres-client.js", () => ({
    default: { getClient: () => CLIENT }
}));
vi.mock("../../../../../src/models/impl/postgres/whitelist/columns.js", () => ({ default: {} }));

describe("WhitelistModel", () => {
    it("includes keys reserved by active operations when generating a new router key", async () => {
        const keys = [{ key: "white_list_1" }, { key: "white_list_2" }];
        CLIENT.any.mockResolvedValue(keys);

        await expect(DefaultWhitelistModel.getKeys({ routerId: "router-1" })).resolves.toEqual(keys);

        const [query, values] = CLIENT.any.mock.calls[0];
        const formatted = pgPromise.as.format(query, values).replace(/\s+/g, " ");
        expect(formatted).toBe(
            "select key from whitelist where router_id = 'router-1' and key is not null union " +
                "select item.key from device_operation_items item join device_operations operation " +
                "on operation.id = item.operation_id where item.router_id = 'router-1' and item.key is not null " +
                "and operation.status in ('PENDING','IN_PROGRESS','ROLLING_BACK')"
        );
    });
});
