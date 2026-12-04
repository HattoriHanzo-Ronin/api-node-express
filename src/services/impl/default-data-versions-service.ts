import type DataVersionsService from "../data-versions-service.js";
import type {
    ChangedDataVersionsParams,
    DataVersionId,
    DataVersionIds
} from "../../types/data-versions/data-versions-model.js";
import type { DataVersionsServiceDependencies } from "../../types/data-versions/default-data-versions-service.js";

/**
 * Default data versions service
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDataVersionsService<Transaction = unknown> implements DataVersionsService<Transaction> {
    private readonly dataVersionsModel: DataVersionsServiceDependencies<Transaction>["dataVersionsModel"];

    constructor({ dataVersionsModel }: DataVersionsServiceDependencies<Transaction>) {
        this.dataVersionsModel = dataVersionsModel;
    }

    /**
     * Returns a data version by its resource identifier
     *
     * @param params.id Resource identifier
     * @returns Data version
     */
    async getById(params: DataVersionId) {
        return this.dataVersionsModel.getById(params);
    }

    /**
     * Returns data versions by their resource identifiers
     *
     * @param params.ids Resource identifiers
     * @returns Data versions
     */
    async getByIds(params: DataVersionIds) {
        return this.dataVersionsModel.getByIds(params);
    }

    /**
     * Returns the versions written in the current transaction
     *
     * @param params.clientTx Transaction client
     * @returns Changed versions
     */
    async getChanged(params: ChangedDataVersionsParams<Transaction>) {
        return this.dataVersionsModel.getChanged(params);
    }
}
