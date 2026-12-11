import { describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import OperationsController from "../../src/controllers/operations-controller.js";

const ID = "550e8400-e29b-41d4-a716-446655440000";
const ITEM_ID = "550e8400-e29b-41d4-a716-446655440001";
const NEXT: NextFunction = vi.fn();

describe("OperationsController", () => {
    it("validates pagination and passes FTP filters as typed values", async () => {
        const data = { data: [], page: 2, pageSize: 10, hasMore: false };
        const operationsFacade = {
            getDevices: vi.fn(),
            getFailedDevices: vi.fn(),
            getFtp: vi.fn().mockResolvedValue({ page: data, version: "6" }),
            resolveOperationItem: vi.fn(),
            startWatching: vi.fn(),
            stopWatching: vi.fn()
        };
        const controller = new OperationsController({ operationsFacade });
        const req = {
            query: { page: "0", pageSize: "10", type: "MOVE", userId: ID, status: "FAILED" }
        } as unknown as Request<Record<string, never>>;
        const res = { json: vi.fn(), set: vi.fn().mockReturnThis() } as unknown as Response;

        await expect(controller.getFtp(req, res, NEXT)).rejects.toMatchObject({ status: 400 });
        expect(operationsFacade.getFtp).not.toHaveBeenCalled();

        req.query.page = "2";
        await controller.getFtp(req, res, NEXT);
        expect(operationsFacade.getFtp).toHaveBeenCalledExactlyOnceWith({
            page: 2,
            pageSize: 10,
            type: "MOVE",
            userId: ID,
            status: "FAILED"
        });
        expect(res.json).toHaveBeenCalledExactlyOnceWith(data);
        expect(res.set).toHaveBeenCalledExactlyOnceWith("Data-Version", "6");
    });

    it("requires a boolean to confirm a failed item", async () => {
        const operationsFacade = {
            getDevices: vi.fn(),
            getFailedDevices: vi.fn(),
            getFtp: vi.fn(),
            resolveOperationItem: vi.fn(),
            startWatching: vi.fn(),
            stopWatching: vi.fn()
        };
        const controller = new OperationsController({ operationsFacade });
        const req = {
            params: { id: ID, itemId: ITEM_ID },
            body: { resolved: "true" }
        } as unknown as Request<{ id: string; itemId: string }>;
        const res = { status: vi.fn().mockReturnThis(), send: vi.fn() } as unknown as Response;

        await expect(controller.resolveOperationItem(req, res, NEXT)).rejects.toMatchObject({ status: 400 });
        expect(operationsFacade.resolveOperationItem).not.toHaveBeenCalled();

        req.body = { resolved: true };
        await controller.resolveOperationItem(req, res, NEXT);
        expect(operationsFacade.resolveOperationItem).toHaveBeenCalledExactlyOnceWith({
            id: ID,
            itemId: ITEM_ID,
            resolved: true
        });
        expect(res.status).toHaveBeenCalledExactlyOnceWith(204);
    });
});
