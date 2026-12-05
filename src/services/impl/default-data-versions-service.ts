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

    async getById(params: DataVersionId) {
        return this.dataVersionsModel.getById(params);
    }

    async getByIds(params: DataVersionIds) {
        return this.dataVersionsModel.getByIds(params);
    }

    async getChanged(params: ChangedDataVersionsParams<Transaction>) {
        return this.dataVersionsModel.getChanged(params);
    }
}
