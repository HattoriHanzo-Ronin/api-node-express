import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";
import type { ITask } from "pg-promise";
import REFRESH_TOKENS_COLUMNS from "./columns.js";
import type {
    DeleteRefreshTokenParams,
    InsertRefreshTokenParams,
    RefreshToken
} from "../../../../types/refresh-tokens/refresh-tokens-model.js";

/**
 * Default PostgreSQL refresh tokens model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultRefreshTokensModel {
    private static readonly CLIENT = PostgresClient.getClient();

    /**
     * Inserts a refresh token
     *
     * @param params.refreshToken Refresh token data
     * @param [params.clientTx] Transaction client
     * @returns Insertion result
     */
    static async insert({ refreshToken, clientTx }: InsertRefreshTokenParams<ITask<unknown>>): Promise<null> {
        return (clientTx ?? DefaultRefreshTokensModel.CLIENT).none(
            PostgresClient.helpers().insert(refreshToken, REFRESH_TOKENS_COLUMNS.insert)
        );
    }

    /**
     * Deletes a refresh token
     *
     * @param params.token Refresh token
     * @param [params.clientTx] Transaction client
     * @returns Deleted token owner or null
     */
    static async delete({
        token,
        clientTx
    }: DeleteRefreshTokenParams<ITask<unknown>>): Promise<Pick<RefreshToken, "user_id"> | null> {
        return (clientTx ?? DefaultRefreshTokensModel.CLIENT).oneOrNone<Pick<RefreshToken, "user_id">>(
            `delete from refresh_tokens
             where token = encode(digest($1, 'sha256'), 'hex')
             returning user_id`,
            [token]
        );
    }
}
