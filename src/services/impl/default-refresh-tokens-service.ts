import type RefreshTokensService from "../refresh-tokens-service.js";
import type { RefreshTokensServiceDependencies } from "../../types/refresh-tokens/default-refresh-tokens-service.js";
import type { DeleteRefreshTokenParams } from "../../types/refresh-tokens/refresh-tokens-model.js";
import type { CreateRefreshTokenParams } from "../../types/refresh-tokens/refresh-tokens-service.js";

/**
 * Default refresh tokens service
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultRefreshTokensService<Transaction> implements RefreshTokensService<Transaction> {
    constructor(private readonly dependencies: RefreshTokensServiceDependencies<Transaction>) {}

    async create({ userId, token, clientTx }: CreateRefreshTokenParams<Transaction>) {
        try {
            await this.dependencies.refreshTokensModel.insert({ clientTx, refreshToken: { user_id: userId, token } });
        } catch (err) {
            this.dependencies.entityError(err);
            throw err;
        }
    }

    async delete(params: DeleteRefreshTokenParams<Transaction>) {
        return this.dependencies.refreshTokensModel.delete(params);
    }
}
