import type WhitelistModel from "../../models/whitelist-model.js";

export type WhitelistServiceDependencies<Transaction> = {
    whitelistModel: WhitelistModel<Transaction>;
    entityError: (error: unknown) => void;
};
