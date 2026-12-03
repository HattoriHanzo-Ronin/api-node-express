import { beforeEach, describe, expect, it, vi } from "vitest";
import AuthFacade from "../../src/facades/impl/default-auth-facade.js";
import type { AuthFacadeDependencies } from "../../src/types/auth/default-auth-facade.js";
import ApiError from "../../src/utils/error/api-error.js";
import API_ERROR from "../../src/config/errors.js";
const logger = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => logger } }));

const createUsersFacadeMock = () => ({ authenticate: vi.fn(), getById: vi.fn() });
const createRefreshTokensServiceMock = () => ({ create: vi.fn(), delete: vi.fn() });
const createAccessTokenProviderMock = () => ({ create: vi.fn(() => "access-token"), verify: vi.fn() });
const createRefreshTokenProviderMock = () => {
    return {
        create: vi.fn(() => "refresh-token"),
        verify: vi.fn(() => ({ id: "1" }))
    };
};

describe("AuthFacade", () => {
    let usersFacade: ReturnType<typeof createUsersFacadeMock>;
    let refreshTokensService: ReturnType<typeof createRefreshTokensServiceMock>;
    let accessTokenProvider: ReturnType<typeof createAccessTokenProviderMock>;
    let refreshTokenProvider: ReturnType<typeof createRefreshTokenProviderMock>;
    let authFacade: AuthFacade<object>;
    const clientTx = {};
    const commit = vi.fn();
    const tx = async <Result>(callback: (client: object) => Result | Promise<Result>) => {
        const result = await callback(clientTx);
        commit();
        return result;
    };

    beforeEach(() => {
        vi.clearAllMocks();
        usersFacade = createUsersFacadeMock();
        refreshTokensService = createRefreshTokensServiceMock();
        accessTokenProvider = createAccessTokenProviderMock();
        refreshTokenProvider = createRefreshTokenProviderMock();
        authFacade = new AuthFacade({
            usersFacade: usersFacade as unknown as AuthFacadeDependencies<object>["usersFacade"],
            refreshTokensService,
            accessTokenProvider,
            refreshTokenProvider,
            tx
        });
    });

    describe("login", () => {
        it("should authenticate user and create session", async () => {
            usersFacade.authenticate.mockResolvedValue({
                id: "1",
                username: "admin",
                roles: ["ADMIN"],
                scope: ["ADMIN"]
            });
            const result = await authFacade.login({ username: "admin", password: "password" });
            expect(logger.info).toHaveBeenCalledWith({
                event: "auth.login.succeeded",
                message: "Login succeeded",
                context: "User: 1"
            });
            expect(result).toEqual({
                user: { id: "1", username: "admin", roles: ["ADMIN"], scope: ["ADMIN"] },
                accessToken: "access-token",
                refreshToken: "refresh-token"
            });
            expect(refreshTokensService.create).toHaveBeenCalledWith({ userId: "1", token: "refresh-token" });
            expect(usersFacade.authenticate).toHaveBeenCalledWith({ username: "admin", password: "password" });
            expect(accessTokenProvider.create).toHaveBeenCalledWith({
                payload: { id: "1", roles: ["ADMIN"], scope: ["ADMIN"] }
            });
            expect(refreshTokenProvider.create).toHaveBeenCalledWith({ payload: { id: "1", jti: expect.any(String) } });
        });
    });

    it("propagates an unexpected authentication failure", async () => {
        usersFacade.authenticate.mockRejectedValue(new Error("failed"));
        await expect(authFacade.login({ username: "admin", password: "password" })).rejects.toThrow("failed");
    });

    describe("refresh", () => {
        it("should refresh an existing session", async () => {
            usersFacade.getById.mockResolvedValue({ id: "1", username: "admin", roles: ["ADMIN"], scope: ["ADMIN"] });
            refreshTokensService.delete.mockResolvedValue({ user_id: "1" });
            const result = await authFacade.refresh({ refreshToken: "previous-token" });
            expect(result).toEqual({
                user: { id: "1", username: "admin", roles: ["ADMIN"], scope: ["ADMIN"] },
                accessToken: "access-token",
                refreshToken: "refresh-token"
            });
            expect(refreshTokensService.create).toHaveBeenCalledWith({
                clientTx,
                userId: "1",
                token: "refresh-token"
            });
            expect(refreshTokensService.delete).toHaveBeenCalledWith({ clientTx, token: "previous-token" });
            expect(refreshTokensService.create).toHaveBeenCalledBefore(refreshTokensService.delete);
            expect(refreshTokensService.delete).toHaveBeenCalledBefore(commit);
            expect(usersFacade.getById).toHaveBeenCalledWith({ id: "1" });
            expect(refreshTokenProvider.verify).toHaveBeenCalledBefore(usersFacade.getById);
            expect(accessTokenProvider.create).toHaveBeenCalledWith({
                payload: { id: "1", roles: ["ADMIN"], scope: ["ADMIN"] }
            });
        });

        it.each([API_ERROR.userNotFound, API_ERROR.aclPermissionDenied])(
            "maps lookup error %s to an invalid token",
            async (code) => {
                usersFacade.getById.mockRejectedValue(new ApiError({ message: "User lookup failed", apiError: code }));
                await expect(authFacade.refresh({ refreshToken: "previous-token" })).rejects.toMatchObject({
                    status: 401,
                    code: API_ERROR.invalidToken
                });
                expect(refreshTokensService.create).not.toHaveBeenCalled();
                expect(refreshTokensService.delete).not.toHaveBeenCalled();
                expect(commit).not.toHaveBeenCalled();
            }
        );

        it("aborts renewal when another request has already deleted the previous token", async () => {
            usersFacade.getById.mockResolvedValue({ id: "1", username: "admin", roles: ["ADMIN"], scope: ["ADMIN"] });
            refreshTokensService.delete.mockResolvedValue(null);
            await expect(authFacade.refresh({ refreshToken: "previous-token" })).rejects.toMatchObject({
                status: 401,
                code: API_ERROR.invalidToken
            });
            expect(commit).not.toHaveBeenCalled();
        });

        it.each([API_ERROR.refreshTokenUserNotFound, API_ERROR.internalError])(
            "maps rotation error %s to an invalid token",
            async (code) => {
                usersFacade.getById.mockResolvedValue({
                    id: "1",
                    username: "admin",
                    roles: ["ADMIN"],
                    scope: ["ADMIN"]
                });
                refreshTokensService.create.mockRejectedValue(
                    new ApiError({
                        message: "El usuario no existe",
                        status: 404,
                        apiError: code
                    })
                );
                await expect(authFacade.refresh({ refreshToken: "previous-token" })).rejects.toMatchObject({
                    status: 401,
                    code: API_ERROR.invalidToken
                });
                expect(refreshTokensService.delete).not.toHaveBeenCalled();
                expect(commit).not.toHaveBeenCalled();
            }
        );

        it("deletes a stored invalid refresh token before returning the validation error", async () => {
            const error = new ApiError({ message: "Token no válido", status: 401, apiError: API_ERROR.invalidToken });
            refreshTokensService.delete.mockResolvedValue({ user_id: "1" });
            refreshTokenProvider.verify.mockImplementationOnce(() => {
                throw error;
            });
            await expect(authFacade.refresh({ refreshToken: "refresh-token" })).rejects.toMatchObject({
                status: 401,
                code: API_ERROR.invalidToken
            });
            expect(usersFacade.getById).not.toHaveBeenCalled();
            expect(refreshTokensService.create).not.toHaveBeenCalled();
            expect(refreshTokensService.delete).toHaveBeenCalledExactlyOnceWith({ token: "refresh-token" });
            expect(commit).not.toHaveBeenCalled();
        });

        it("aborts the transaction when inserting the replacement fails", async () => {
            usersFacade.getById.mockResolvedValue({ id: "1", username: "admin", roles: ["ADMIN"], scope: ["ADMIN"] });
            refreshTokensService.create.mockRejectedValue(new Error("Database error"));
            await expect(authFacade.refresh({ refreshToken: "refresh-token" })).rejects.toThrow("Database error");
            expect(refreshTokensService.delete).not.toHaveBeenCalled();
            expect(commit).not.toHaveBeenCalled();
        });

        it("propagates an unexpected user lookup failure", async () => {
            const error = new Error("Database error");
            usersFacade.getById.mockRejectedValue(error);
            await expect(authFacade.refresh({ refreshToken: "refresh-token" })).rejects.toBe(error);
            expect(refreshTokensService.create).not.toHaveBeenCalled();
            expect(refreshTokensService.delete).not.toHaveBeenCalled();
            expect(commit).not.toHaveBeenCalled();
        });
    });

    describe("logout", () => {
        it("should revoke an existing session", async () => {
            refreshTokensService.delete.mockResolvedValue({ user_id: "1" });
            await expect(authFacade.logout({ refreshToken: "refresh-token" })).resolves.toBeNull();
            expect(refreshTokensService.delete).toHaveBeenCalledWith({ token: "refresh-token" });
        });
    });
});
