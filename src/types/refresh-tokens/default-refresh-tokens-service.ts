import type RefreshTokensModel from "../../models/refresh-tokens-model.js";

export type RefreshTokensServiceDependencies = {
    refreshTokensModel: RefreshTokensModel;
    entityError: (error: unknown) => void;
};
