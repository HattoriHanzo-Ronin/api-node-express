import { randomUUID } from "node:crypto";
import type AuthFacade from "../auth-facade.js";
import type { AuthFacadeDependencies } from "../../types/auth/default-auth-facade.js";
import type { AuthRefreshParams, AuthSession } from "../../types/auth/auth-facade.js";
import type { UserCredentials } from "../../types/users/users-model.js";
import type { MappedUser, MappedUserIdentity } from "../../types/users/users-mapper.js";
import ApiError from "../../utils/error/api-error.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";

const { authLoginSucceeded, authRefreshSucceeded, authLogoutSucceeded } = LOG_EVENT;
const { invalidToken } = API_ERROR;

/**
 * Default authentication facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultAuthFacade<Transaction> implements AuthFacade {
    private static readonly LOGGER = Logger.getLogger(DefaultAuthFacade);

    constructor(private readonly dependencies: AuthFacadeDependencies<Transaction>) {}

    /**
     * Authenticates a user and creates a session
     *
     * @param params.username Username
     * @param params.password Password
     * @returns Authentication payload
     */
    async login({ username, password }: UserCredentials) {
        const user = await this.dependencies.usersFacade.authenticate({ username, password });
        const session = this.createPayload(user);
        await this.dependencies.refreshTokensService.create({ userId: user.id, token: session.refreshToken });
        DefaultAuthFacade.LOGGER.info({
            event: authLoginSucceeded,
            message: "Login succeeded",
            context: `User: ${session.user.id}`
        });
        return session;
    }

    /**
     * Refreshes an existing session
     *
     * @param params.refreshToken Refresh token
     * @returns Authentication payload
     */
    async refresh({ refreshToken }: AuthRefreshParams) {
        const { refreshTokenProvider, refreshTokensService, usersFacade, tx } = this.dependencies;
        const token = { token: refreshToken };
        let user: MappedUser;
        try {
            const { id } = refreshTokenProvider.verify(token);
            user = await usersFacade.getById({ id });
        } catch (error) {
            const isApiError = error instanceof ApiError;
            if (isApiError && error.code === invalidToken) {
                await refreshTokensService.delete(token);
            }

            this.checkInvalidToken(isApiError);
            throw error;
        }

        const { id } = user;
        const session = this.createPayload(user);
        try {
            await tx(async (clientTx) => {
                await refreshTokensService.create({ clientTx, userId: id, token: session.refreshToken });
                const deleted = await refreshTokensService.delete({ clientTx, ...token });
                this.checkInvalidToken(deleted === null);
            });
        } catch (error) {
            this.checkInvalidToken(error instanceof ApiError);
            throw error;
        }

        DefaultAuthFacade.LOGGER.info({
            event: authRefreshSucceeded,
            message: "Token refresh succeeded",
            context: `User: ${id}`
        });
        return session;
    }

    /**
     * Revokes an existing session
     *
     * @param params.refreshToken Refresh token
     * @returns null after revoking the refresh token
     */
    async logout({ refreshToken }: AuthRefreshParams) {
        await this.dependencies.refreshTokensService.delete({ token: refreshToken });
        DefaultAuthFacade.LOGGER.info({ event: authLogoutSucceeded, message: "Logout succeeded" });
        return null;
    }

    private checkInvalidToken(condition: boolean): void {
        ApiError.handle([{ condition, message: "Token no válido", status: 401, apiError: invalidToken }]);
    }

    private createPayload({ id, username, ...acl }: MappedUserIdentity): AuthSession {
        return {
            user: { id, username, ...acl },
            accessToken: this.dependencies.accessTokenProvider.create({ payload: { id, ...acl } }),
            refreshToken: this.dependencies.refreshTokenProvider.create({ payload: { id, jti: randomUUID() } })
        };
    }
}
