import type UsersFacade from "../../facades/users-facade.js";
import type RefreshTokensService from "../../services/refresh-tokens-service.js";
import type TokenProvider from "../../utils/token-providers/token-provider.js";
import type { AuthAccessTokenPayload, AuthRefreshTokenPayload, VerifiedAccessToken } from "./auth-facade.js";

export type AuthFacadeDependencies<Transaction> = {
    usersFacade: UsersFacade;
    refreshTokensService: RefreshTokensService<Transaction>;
    accessTokenProvider: TokenProvider<AuthAccessTokenPayload, VerifiedAccessToken>;
    refreshTokenProvider: TokenProvider<AuthRefreshTokenPayload>;
    tx: <Result>(callback: (clientTx: Transaction) => Result | Promise<Result>) => Promise<Result>;
};
