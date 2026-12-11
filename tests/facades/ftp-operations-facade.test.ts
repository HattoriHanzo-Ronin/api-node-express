import { describe, expect, it, vi } from "vitest";
import DefaultFtpOperationsFacade from "../../src/facades/impl/default-ftp-operations-facade.js";
import DefaultFtpOperationsMapper from "../../src/mappers/impl/default-ftp-operations-mapper.js";

describe("FtpOperationsFacade", () => {
    it("creates a parent move without inserting items", async () => {
        const operations = {
            persistQueued: vi.fn(),
            updateStatusInTransaction: vi.fn(),
            getById: vi.fn(),
            getAll: vi.fn(),
            insert: vi.fn().mockResolvedValue({ id: "move" }),
            updateStatus: vi.fn()
        };
        const items = {
            transfer: vi.fn(),
            reset: vi.fn(),
            getByOperations: vi.fn(),
            insertMany: vi.fn(),
            updateStatus: vi.fn(),
            updateDestination: vi.fn()
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });

        await expect(facade.create({ clientTx: {}, operation: { user_id: "user", type: "MOVE" } })).resolves.toEqual({
            id: "move",
            parent_id: null,
            items: []
        });
        expect(items.insertMany).not.toHaveBeenCalled();
    });

    it("transfers the remaining items to a child MOVE and creates its COPY in one transaction", async () => {
        const clientTx = {};
        const operations = {
            persistQueued: vi.fn(),
            getById: vi.fn(),
            getAll: vi.fn(),
            updateStatus: vi.fn(),
            updateStatusInTransaction: vi.fn().mockResolvedValue({ id: "original" }),
            insert: vi.fn().mockResolvedValueOnce({ id: "compound" }).mockResolvedValueOnce({ id: "copy" })
        };
        const items = {
            getByOperations: vi.fn(),
            insertMany: vi.fn(),
            updateStatus: vi.fn(),
            updateDestination: vi.fn(),
            reset: vi.fn(),
            transfer: vi.fn().mockResolvedValue(2)
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });
        const result = await facade.splitMove({ clientTx, sourceId: "original", userId: "user", itemIds: ["a", "b"] });
        expect(result.move).toMatchObject({ id: "compound", parent_id: "original" });
        expect(result.copy.id).toBe("copy");
        expect(items.transfer).toHaveBeenCalledWith({
            clientTx,
            sourceId: "original",
            destinationId: "compound",
            itemIds: ["a", "b"]
        });
        expect(operations.insert).toHaveBeenNthCalledWith(1, {
            clientTx,
            operation: { parent_id: "original", user_id: "user", type: "MOVE" }
        });
        expect(operations.updateStatusInTransaction).not.toHaveBeenCalled();
        expect(operations.insert).toHaveBeenLastCalledWith({
            clientTx,
            operation: { parent_id: "compound", user_id: "user", type: "COPY" }
        });
        expect(items.insertMany).not.toHaveBeenCalled();
    });

    it("does not create COPY if not all items were transferred", async () => {
        const clientTx = {};
        const operations = {
            persistQueued: vi.fn(),
            getById: vi.fn(),
            getAll: vi.fn(),
            updateStatus: vi.fn(),
            updateStatusInTransaction: vi.fn(),
            insert: vi.fn().mockResolvedValue({ id: "compound" })
        };
        const items = {
            getByOperations: vi.fn(),
            insertMany: vi.fn(),
            updateStatus: vi.fn(),
            updateDestination: vi.fn(),
            reset: vi.fn(),
            transfer: vi.fn().mockResolvedValue(1)
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });
        await expect(
            facade.splitMove({ clientTx, sourceId: "original", userId: "user", itemIds: ["a", "b"] })
        ).rejects.toThrow();
        expect(operations.insert).toHaveBeenCalledOnce();
        expect(operations.insert).toHaveBeenCalledTimes(1);
    });

    it("finishes COPY, resets MOVE items and creates DELETE in the same transaction", async () => {
        const clientTx = {};
        const operations = {
            persistQueued: vi.fn(),
            getById: vi.fn(),
            getAll: vi.fn(),
            updateStatus: vi.fn(),
            updateStatusInTransaction: vi.fn().mockResolvedValue({ id: "copy" }),
            insert: vi.fn().mockResolvedValue({ id: "delete" })
        };
        const items = {
            getByOperations: vi.fn(),
            insertMany: vi.fn(),
            updateStatus: vi.fn(),
            updateDestination: vi.fn(),
            reset: vi.fn(),
            transfer: vi.fn()
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });
        await expect(
            facade.startMoveDelete({ clientTx, parentId: "move", copyId: "copy", userId: "user" })
        ).resolves.toEqual({ id: "delete", parent_id: "move", items: [] });
        expect(operations.updateStatusInTransaction).toHaveBeenCalledWith({
            clientTx,
            id: "copy",
            status: "COMPLETED"
        });
        expect(items.reset).toHaveBeenCalledWith({ clientTx, operation_id: "move" });
        expect(operations.insert).toHaveBeenCalledWith({
            clientTx,
            operation: { parent_id: "move", user_id: "user", type: "DELETE" }
        });
        expect(items.insertMany).not.toHaveBeenCalled();
    });

    it("does not create DELETE when resetting the shared items fails", async () => {
        const clientTx = {};
        const failure = new Error("reset failed");
        const operations = {
            persistQueued: vi.fn(),
            getById: vi.fn(),
            getAll: vi.fn(),
            updateStatus: vi.fn(),
            updateStatusInTransaction: vi.fn().mockResolvedValue({ id: "copy" }),
            insert: vi.fn()
        };
        const items = {
            getByOperations: vi.fn(),
            insertMany: vi.fn(),
            updateStatus: vi.fn(),
            updateDestination: vi.fn(),
            reset: vi.fn().mockRejectedValue(failure),
            transfer: vi.fn()
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });
        await expect(
            facade.startMoveDelete({ clientTx, parentId: "move", copyId: "copy", userId: "user" })
        ).rejects.toBe(failure);
        expect(operations.insert).not.toHaveBeenCalled();
    });

    it("returns completed children when filtering by parent without a status filter", async () => {
        const child = {
            id: "child",
            parent_id: "parent",
            user_id: "user",
            type: "COPY" as const,
            status: "COMPLETED" as const,
            created_at: new Date()
        };
        const operations = {
            persistQueued: vi.fn(),
            updateStatusInTransaction: vi.fn(),
            getById: vi.fn(),
            getAll: vi.fn().mockResolvedValue([child]),
            insert: vi.fn(),
            updateStatus: vi.fn()
        };
        const items = {
            transfer: vi.fn(),
            reset: vi.fn(),
            getByOperations: vi.fn().mockResolvedValue([]),
            insertMany: vi.fn(),
            updateStatus: vi.fn(),
            updateDestination: vi.fn()
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });

        await expect(facade.getAll({ parentId: "parent" })).resolves.toEqual([
            {
                id: "child",
                parent_id: "parent",
                user_id: "user",
                type: "COPY",
                status: "COMPLETED",
                created_at: child.created_at,
                items: []
            }
        ]);
        expect(operations.getAll).toHaveBeenCalledWith({ parentId: "parent", statuses: undefined });
    });

    it("passes multiple statuses to the operation service", async () => {
        const operations = {
            persistQueued: vi.fn(),
            updateStatusInTransaction: vi.fn(),
            getById: vi.fn(),
            getAll: vi.fn().mockResolvedValue([]),
            insert: vi.fn(),
            updateStatus: vi.fn()
        };
        const items = {
            transfer: vi.fn(),
            reset: vi.fn(),
            getByOperations: vi.fn(),
            insertMany: vi.fn(),
            updateStatus: vi.fn(),
            updateDestination: vi.fn()
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });

        await facade.getAll({ statuses: ["PENDING", "ROLLING_BACK"], userId: "user", orderBy: "queue_position" });
        expect(operations.getAll).toHaveBeenCalledWith({
            statuses: ["PENDING", "ROLLING_BACK"],
            parentId: undefined,
            userId: "user",
            orderBy: "queue_position"
        });
    });

    it("creates an operation and its items in the same transaction", async () => {
        const clientTx = {};
        const operation = {
            id: "operation",
            parent_id: "parent",
            user_id: "user",
            type: "COPY" as const,
            status: "PENDING" as const,
            created_at: new Date()
        };
        const item = {
            id: "item",
            operation_id: operation.id,
            source_path: "a",
            destination_path: "b",
            status: "PENDING" as const
        };
        const operations = {
            persistQueued: vi.fn(),
            updateStatusInTransaction: vi.fn(),
            getById: vi.fn(),
            getAll: vi.fn(),
            insert: vi.fn().mockResolvedValue(operation),
            updateStatus: vi.fn()
        };
        const items = {
            transfer: vi.fn(),
            reset: vi.fn(),
            getByOperations: vi.fn(),
            insertMany: vi
                .fn()
                .mockResolvedValue([
                    { id: item.id, source_path: item.source_path, destination_path: item.destination_path }
                ]),
            updateStatus: vi.fn(),
            updateDestination: vi.fn()
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });

        const result = await facade.create({
            clientTx,
            operation: { parent_id: "parent", user_id: "user", type: "COPY" },
            items: [{ source_path: "a", destination_path: "b" }]
        });
        expect(operations.insert).toHaveBeenCalledWith({
            clientTx,
            operation: { parent_id: "parent", user_id: "user", type: "COPY" }
        });
        expect(items.insertMany).toHaveBeenCalledWith({
            clientTx,
            items: [{ operation_id: operation.id, source_path: "a", destination_path: "b" }]
        });
        expect(result.id).toBe(operation.id);
        expect(result.parent_id).toBe("parent");
        expect(result.items).toEqual([{ id: item.id, source_path: "a", destination_path: "b" }]);
    });

    it("propagates an item insertion error through the transaction", async () => {
        const operation = {
            id: "operation",
            parent_id: null,
            user_id: "user",
            type: "COPY" as const,
            status: "PENDING" as const,
            created_at: new Date()
        };
        const error = new Error("insert failed");
        const operations = {
            persistQueued: vi.fn(),
            updateStatusInTransaction: vi.fn(),
            getById: vi.fn(),
            getAll: vi.fn(),
            insert: vi.fn().mockResolvedValue(operation),
            updateStatus: vi.fn()
        };
        const items = {
            transfer: vi.fn(),
            reset: vi.fn(),
            getByOperations: vi.fn(),
            insertMany: vi.fn().mockRejectedValue(error),
            updateStatus: vi.fn(),
            updateDestination: vi.fn()
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });

        await expect(
            facade.create({
                clientTx: {},
                operation: { user_id: "user", type: "COPY" },
                items: [{ source_path: "a", destination_path: "b" }]
            })
        ).rejects.toBe(error);
        expect(operations.insert).toHaveBeenCalledWith({
            clientTx: {},
            operation: { parent_id: null, user_id: "user", type: "COPY" }
        });
    });

    it("returns an operation with its mapped items", async () => {
        const operation = {
            id: "operation",
            parent_id: null,
            user_id: "user",
            type: "COPY" as const,
            status: "PENDING" as const,
            created_at: new Date()
        };
        const item = {
            id: "item",
            operation_id: operation.id,
            source_path: "a",
            destination_path: "b",
            status: "APPLYING" as const
        };
        const operations = {
            persistQueued: vi.fn(),
            updateStatusInTransaction: vi.fn(),
            getById: vi.fn().mockResolvedValue(operation),
            getAll: vi.fn(),
            insert: vi.fn(),
            updateStatus: vi.fn(),
            delete: vi.fn()
        };
        const items = {
            transfer: vi.fn(),
            reset: vi.fn(),
            getByOperations: vi.fn().mockResolvedValue([item]),
            insertMany: vi.fn(),
            updateStatus: vi.fn(),
            updateDestination: vi.fn()
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });

        await expect(facade.getById({ id: operation.id })).resolves.toEqual({
            id: operation.id,
            parent_id: null,
            user_id: "user",
            type: "COPY",
            status: "PENDING",
            created_at: operation.created_at,
            items: [
                { id: item.id, operation_id: operation.id, source_path: "a", destination_path: "b", status: "APPLYING" }
            ]
        });
        expect(items.getByOperations).toHaveBeenCalledWith({ operationIds: [operation.id] });
    });

    it("returns null when the operation does not exist", async () => {
        const operations = {
            persistQueued: vi.fn(),
            updateStatusInTransaction: vi.fn(),
            getById: vi.fn().mockResolvedValue(null),
            getAll: vi.fn(),
            insert: vi.fn(),
            updateStatus: vi.fn(),
            delete: vi.fn()
        };
        const items = {
            transfer: vi.fn(),
            reset: vi.fn(),
            getByOperations: vi.fn(),
            insertMany: vi.fn(),
            updateStatus: vi.fn(),
            updateDestination: vi.fn()
        };
        const facade = new DefaultFtpOperationsFacade({
            ftpOperationsService: operations,
            ftpOperationItemsService: items,
            ftpOperationsMapper: DefaultFtpOperationsMapper
        });

        await expect(facade.getById({ id: "missing" })).resolves.toBeNull();
        expect(items.getByOperations).not.toHaveBeenCalled();
    });
});
