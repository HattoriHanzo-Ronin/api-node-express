import type {
    FtpOperationDetails,
    FtpOperationMapping,
    FtpOperationItemsMapping
} from "../../types/ftp-operations/ftp-operations-mapper.js";
import type { FtpOperationItem } from "../../types/ftp-operations/ftp-operation-items-model.js";

/**
 * Default FTP operations mapper
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultFtpOperationsMapper {
    /**
     * Maps operation items for persistence
     *
     * @param params.operationId Operation identifier
     * @param params.items Operation items
     * @returns Items for persistence
     */
    static toPersistence({ operationId, items }: FtpOperationItemsMapping): Omit<FtpOperationItem, "id" | "status">[] {
        return items.map((item) => ({ operation_id: operationId, ...item }));
    }

    /**
     * Maps an operation and its items
     *
     * @param params.operation Operation data
     * @param params.items Operation items
     * @returns Operation with its items
     */
    static toDomain({ operation, items }: FtpOperationMapping): FtpOperationDetails {
        return { ...operation, items };
    }
}
