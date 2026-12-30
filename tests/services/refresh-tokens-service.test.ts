import { DatabaseError } from "pg-protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/logger/logger.js", () => {
    return {
        default: { getLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }
    };
});
import RefreshTokensService from "../../src/services/impl/default-refresh-tokens-service.js";
import PostgresErrors from "../../src/utils/error/postgres/postgres-errors.js";

const createRefreshTokensModelMock = () => ({ insert: vi.fn(), delete: vi.fn() });

describe("RefreshTokensService", () => {
    let refreshTokensModel: ReturnType<typeof createRefreshTokensModelMock>;
    let refreshTokensService: RefreshTokensService<object>;

    const clientTx = {};

    beforeEach(() => {
        refreshTokensModel = createRefreshTokensModelMock();
        refreshTokensService = new RefreshTokensService({
            refreshTokensModel,
            entityError: PostgresErrors.refreshTokens
        });
    });

    describe("create", () => {
        it("passes the transaction client when creating a refresh token", async () => {
            refreshTokensModel.insert.mockResolvedValue(null);
            await refreshTokensService.create({ clientTx, userId: "1", token: "refresh-token" });
            expect(refreshTokensModel.insert).toHaveBeenCalledWith({
                clientTx,
                refreshToken: { user_id: "1", token: "refresh-token" }
            });
        });

        it("should fail if user does not exist", async () => {
            refreshTokensModel.insert.mockRejectedValue(
                Object.assign(new DatabaseError("database failure", 0, "error"), {
                    code: "23503",
                    constraint: "refresh_tokens_user_id_fk"
                })
            );
            await expect(refreshTokensService.create({ userId: "1", token: "refresh-token" })).rejects.toThrow(
                "El usuario no existe"
            );
        });

        it("rejects issuance when the database trigger refuses to create the token", async () => {
            refreshTokensModel.insert.mockRejectedValue(
                Object.assign(new DatabaseError("User is inactive", 0, "error"), {
                    code: "23514",
                    constraint: "refresh_tokens_user_active_check"
                })
            );

            await expect(
                refreshTokensService.create({ clientTx, userId: "1", token: "refresh-token" })
            ).rejects.toMatchObject({ status: 401 });
        });

        it("preserves an unknown foreign key violation instead of reporting a missing user", async () => {
            const error = Object.assign(new DatabaseError("unexpected foreign key", 0, "error"), {
                code: "23503",
                constraint: "another_foreign_key"
            });
            refreshTokensModel.insert.mockRejectedValue(error);
            await expect(refreshTokensService.create({ userId: "1", token: "refresh-token" })).rejects.toBe(error);
        });

        it("should rethrow unexpected errors", async () => {
            refreshTokensModel.insert.mockRejectedValue(new Error("Database error"));
            await expect(refreshTokensService.create({ userId: "1", token: "refresh-token" })).rejects.toThrow(
                "Database error"
            );
        });
    });

    describe("delete", () => {
        it("returns the owner identifier of the deleted refresh token", async () => {
            refreshTokensModel.delete.mockResolvedValue({ user_id: "1" });
            await expect(refreshTokensService.delete({ clientTx, token: "refresh-token" })).resolves.toEqual({
                user_id: "1"
            });
            expect(refreshTokensModel.delete).toHaveBeenCalledWith({ clientTx, token: "refresh-token" });
        });

        it("propagates deletion failures", async () => {
            const error = new Error("Database error");
            refreshTokensModel.delete.mockRejectedValue(error);

            await expect(refreshTokensService.delete({ clientTx, token: "refresh-token" })).rejects.toBe(error);
        });
    });
});
