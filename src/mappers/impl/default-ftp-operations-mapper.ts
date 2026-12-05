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
    static toPersistence({ operationId, items }: FtpOperationItemsMapping): Omit<FtpOperationItem, "id" | "status">[] {
        return items.map((item) => ({ operation_id: operationId, ...item }));
    }

    static toDomain({ operation, items }: FtpOperationMapping): FtpOperationDetails {
        return { ...operation, items };
    }
}
