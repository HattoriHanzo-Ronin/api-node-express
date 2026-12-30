import type { DeleteRefreshTokenParams, RefreshToken } from "../types/refresh-tokens/refresh-tokens-model.js";
import type { CreateRefreshTokenParams } from "../types/refresh-tokens/refresh-tokens-service.js";

/**
 * Refresh tokens service contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface RefreshTokensService<Transaction> {
    /**
     * Creates a refresh token
     *
     * @param params.userId User identifier
     * @param params.token Refresh token
     * @param [params.clientTx] Transaction client
     */
    create(params: CreateRefreshTokenParams<Transaction>): Promise<void>;

    /**
     * Deletes a refresh token
     *
     * @param params.token Refresh token
     * @param [params.clientTx] Transaction client
     * @returns Deleted token owner or null
     */
    delete(params: DeleteRefreshTokenParams<Transaction>): Promise<Pick<RefreshToken, "user_id"> | null>;
}
