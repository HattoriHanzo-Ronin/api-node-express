import type RefreshTokensModel from "../../models/refresh-tokens-model.js";

export type RefreshTokensServiceDependencies<Transaction> = {
    refreshTokensModel: RefreshTokensModel<Transaction>;
    entityError: (error: unknown) => void;
};
