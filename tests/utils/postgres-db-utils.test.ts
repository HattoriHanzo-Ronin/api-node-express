import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/connection/postgres/postgres-client.js", () => ({ default: {} }));

import PostgresDbUtils from "../../src/utils/postgres-db-utils.js";

describe("PostgresDbUtils", () => {
    it("builds conditions for present scalar and array filters", () => {
        expect(
            PostgresDbUtils.buildWhere({ user_id: "user", status: ["QUEUED", "PENDING"], parent_id: undefined })
        ).toEqual({
            where: 'where "user_id" = $1 and "status" in ($2:csv)',
            values: ["user", ["QUEUED", "PENDING"]]
        });
    });

    it("keeps false and zero and omits empty arrays", () => {
        expect(PostgresDbUtils.buildWhere({ active: false, position: 0, status: [] })).toEqual({
            where: 'where "active" = $1 and "position" = $2',
            values: [false, 0]
        });
    });

    it("omits absent filters and quotes column names", () => {
        expect(PostgresDbUtils.buildWhere({ user_id: null, status: undefined })).toEqual({ where: "", values: [] });
        expect(PostgresDbUtils.buildWhere({ 'name"test': "value" })).toEqual({
            where: 'where "name""test" = $1',
            values: ["value"]
        });
    });
});
