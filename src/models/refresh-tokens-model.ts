import type {
    DeleteRefreshTokenParams,
    InsertRefreshTokenParams,
    RefreshToken
} from "../types/refresh-tokens/refresh-tokens-model.js";

export default interface RefreshTokensModel<Transaction> {
    /**
     * Inserts a refresh token
     *
     * @param params.refreshToken Refresh token data
     * @param [params.clientTx] Transaction client
     * @returns Insertion result
     */
    insert(params: InsertRefreshTokenParams<Transaction>): Promise<null>;

    /**
     * Deletes a refresh token
     *
     * @param params.token Refresh token
     * @param [params.clientTx] Transaction client
     * @returns Deleted token owner or null
     */
    delete(params: DeleteRefreshTokenParams<Transaction>): Promise<Pick<RefreshToken, "user_id"> | null>;
}
