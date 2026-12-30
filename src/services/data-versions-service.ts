import type {
    ChangedDataVersionsParams,
    DataVersion,
    DataVersionId,
    DataVersionIds
} from "../types/data-versions/data-versions-model.js";

/**
 * Data versions service contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface DataVersionsService<Transaction> {
    /**
     * Returns a data version by its resource identifier
     *
     * @param params.id Resource identifier
     * @returns Data version
     */
    getById(params: DataVersionId): Promise<Pick<DataVersion, "version">>;

    /**
     * Returns data versions by their resource identifiers
     *
     * @param params.ids Resource identifiers
     * @returns Data versions
     */
    getByIds(params: DataVersionIds): Promise<DataVersion[]>;

    /**
     * Returns the versions written in the current transaction
     * @param params.clientTx Transaction client
     * @returns Changed versions
     */
    getChanged(params: ChangedDataVersionsParams<Transaction>): Promise<DataVersion[]>;
}
