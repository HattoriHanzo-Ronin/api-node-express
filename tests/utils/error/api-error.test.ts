import { describe, expect, it } from "vitest";
import ApiError from "../../../src/utils/error/api-error.js";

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
});
