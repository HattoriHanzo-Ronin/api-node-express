import type WhitelistService from "../whitelist-service.js";
import type { WhitelistServiceDependencies } from "../../types/whitelist/default-whitelist-service.js";
import type { DeleteWhitelistParams, InsertWhitelistParams } from "../../types/whitelist/whitelist-model.js";
import type { GetWhitelistKeyParams } from "../../types/whitelist/whitelist-service.js";

/**
 * Default whitelist service
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultWhitelistService<Transaction> implements WhitelistService<Transaction> {
    constructor(private readonly dependencies: WhitelistServiceDependencies<Transaction>) {}

    async getKey({ routerId, generateKey }: GetWhitelistKeyParams) {
        return generateKey(await this.dependencies.whitelistModel.getKeys({ routerId }));
    }

    async create({ clientTx, whitelist }: InsertWhitelistParams<Transaction>) {
        try {
            return await this.dependencies.whitelistModel.insert({ clientTx, whitelist });
        } catch (err) {
            this.dependencies.entityError(err);
            throw err;
        }
    }

    async delete(params: DeleteWhitelistParams<Transaction>) {
        return this.dependencies.whitelistModel.delete(params);
    }
}
