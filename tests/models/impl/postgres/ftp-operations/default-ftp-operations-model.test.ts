import { beforeEach, describe, expect, it, vi } from "vitest";
import pgPromise from "pg-promise";

const client = vi.hoisted(() => ({ any: vi.fn() }));
vi.mock("../../../../../src/utils/connection/postgres/postgres-client.js", () => ({
    default: { getClient: () => client }
}));
vi.mock("../../../../../src/models/impl/postgres/ftp-operations/columns.js", () => ({
    FTP_OPERATIONS_COLUMNS: {}
}));

import DefaultFtpOperationsModel from "../../../../../src/models/impl/postgres/ftp-operations/default-ftp-operations-model.js";

describe("FtpOperationsModel", () => {
    beforeEach(() => vi.resetAllMocks());

    it("queries present filters with parameterized values", async () => {
        client.any.mockResolvedValue([]);
        await DefaultFtpOperationsModel.getAll({ statuses: ["QUEUED", "PENDING"], parentId: "parent-id" });
        const [query, values] = client.any.mock.calls[0];
        expect(query).toBe(
            'select * from ftp_operations where "status" in ($1:csv) and "parent_id" = $2 order by $3:name'
        );
        expect(values).toEqual([["QUEUED", "PENDING"], "parent-id", "created_at"]);
    });

    it("queries all operations without a WHERE clause when filters are absent", async () => {
        client.any.mockResolvedValue([]);
        await DefaultFtpOperationsModel.getAll({});
        const [query, values] = client.any.mock.calls[0];
        expect(query).toBe("select * from ftp_operations order by $1:name");
        expect(values).toEqual(["created_at"]);
    });

    it("pages filtered operations in a stable order and fetches one extra row", async () => {
        client.any.mockResolvedValue([]);
        await DefaultFtpOperationsModel.getAll({
            statuses: ["FAILED"],
            type: "MOVE",
            pagination: { page: 3, pageSize: 10 }
        });
        const [query, values] = client.any.mock.calls[0];
        expect(query).toBe(
            'select * from ftp_operations where "status" in ($1:csv) and "type" = $2 order by created_at desc, id desc limit $3 offset $4'
        );
        expect(values).toEqual([["FAILED"], "MOVE", 11, 20]);
    });

    it("orders queued operations by their queue position", async () => {
        client.any.mockResolvedValue([]);
        await DefaultFtpOperationsModel.getAll({ statuses: ["QUEUED"], orderBy: "queue_position" });
        const [query, values] = client.any.mock.calls[0];
        expect(query).toBe('select * from ftp_operations where "status" in ($1:csv) order by $2:name');
        expect(values).toEqual([["QUEUED"], "queue_position"]);
        expect(pgPromise.as.format(query, values)).toBe(
            `select * from ftp_operations where "status" in ('QUEUED') order by "queue_position"`
        );
    });
});
