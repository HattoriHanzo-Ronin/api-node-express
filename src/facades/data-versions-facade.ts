import type {
    ChangedDataVersionsParams,
    DataVersion,
    DataVersionId
} from "../types/data-versions/data-versions-model.js";
import type { DataVersionsId } from "../types/data-versions/data-versions-facade.js";

/**
 * Data versions facade contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface DataVersionsFacade<Transaction> {
    /**
     * Returns data versions by their resource identifiers
     *
     * @param params.id Resource identifier or identifiers
     * @returns Data version or versions
     */
    getById(params: DataVersionId): Promise<Pick<DataVersion, "version">>;
    getById(params: DataVersionsId): Promise<Record<string, string>>;

    /**
     * Returns the versions written in the current transaction
     * @param params.clientTx Transaction client
     * @returns Changed versions
     */
    getChanged(params: ChangedDataVersionsParams<Transaction>): Promise<Record<string, string>>;
}
