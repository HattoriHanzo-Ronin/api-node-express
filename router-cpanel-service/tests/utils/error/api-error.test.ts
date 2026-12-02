import { describe, expect, it, vi } from "vitest";
import ApiError from "../../../src/utils/error/api-error.js";
import { API_ERROR } from "../../../src/config/errors.js";

describe("ApiError", () => {
    it("preserves Error behavior and public serialization through read-only accessors", () => {
        const cause = new Error("Original failure");
        const error = new ApiError({
            message: "Missing",
            status: 404,
            apiError: "ROUTE_NOT_FOUND",
            context: { id: "resource-id" },
            cause
        });
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe("Missing");
        expect(error.cause).toBe(cause);
        expect(error.stack).toContain("ApiError: Missing");
        expect(Reflect.set(error, "status", 200)).toBe(false);
        expect(error.status).toBe(404);
        expect(JSON.parse(JSON.stringify(error))).toEqual({
            name: "ApiError",
            status: 404,
            code: "ROUTE_NOT_FOUND",
            context: { id: "resource-id" }
        });
    });

    it("should throw an ApiError for a matching condition", () => {
        expect(() => {
            return ApiError.handle([
                {
                    condition: true,
                    message: "Valor no válido",
                    status: 400,
                    apiError: API_ERROR.routerSessionInvalid
                }
            ]);
        }).toThrow(expect.objectContaining({ code: "ROUTER_SESSION_INVALID", status: 400 }));
    });

    it("should execute matching actions without throwing when no message is supplied", () => {
        const execute = vi.fn();
        ApiError.handle([{ condition: true, execute }]);
        expect(execute).toHaveBeenCalledWith();
    });
});
