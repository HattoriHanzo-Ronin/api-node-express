export type RefreshToken = { user_id: string; token: string };
export type RefreshTokenParams = Pick<RefreshToken, "token">;
export type InsertRefreshTokenParams<Transaction> = { refreshToken: RefreshToken; clientTx?: Transaction };
export type DeleteRefreshTokenParams<Transaction> = RefreshTokenParams & { clientTx?: Transaction };
