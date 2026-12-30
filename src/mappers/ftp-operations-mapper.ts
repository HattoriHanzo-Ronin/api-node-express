import type {
    FtpOperationDetails,
    FtpOperationMapping,
    FtpOperationItemsMapping
} from "../types/ftp-operations/ftp-operations-mapper.js";
import type { FtpOperationItem } from "../types/ftp-operations/ftp-operation-items-model.js";

/**
 * FTP operations mapper contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface FtpOperationsMapper {
    /**
     * Maps operation items for persistence
     *
     * @param params.operationId Operation identifier
     * @param params.items Operation items
     * @returns Items for persistence
     */
    toPersistence(params: FtpOperationItemsMapping): Omit<FtpOperationItem, "id" | "status">[];

    /**
     * Maps an operation and its items
     *
     * @param params.operation Operation data
     * @param params.items Operation items
     * @returns Operation with its items
     */
    toDomain(params: FtpOperationMapping): FtpOperationDetails;
}
