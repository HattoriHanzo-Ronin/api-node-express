import type { ResolveDeviceOperationItem } from "../types/device-operations/device-operations-facade.js";
import type { FtpOperationDetails } from "../types/ftp-operations/ftp-operations-mapper.js";
import type {
    DeviceHistoryOperation,
    DeviceOperationsQuery,
    FtpOperationsQuery
} from "../types/operations/operations-facade.js";
import type { OperationsPage } from "../types/operations/operations-pagination.js";

export default interface OperationsFacade {
    /**
     * Returns a page of device operations with their items
     *
     * @param [params.deviceId] Device identifier
     * @param [params.routerId] Router identifier
     * @param [params.type] Operation type
     * @param [params.status] Operation status
     * @param params.page Page number
     * @param params.pageSize Operations per page
     * @returns Page of device operations
     */
    getDevices(params: DeviceOperationsQuery): Promise<OperationsPage<DeviceHistoryOperation>>;

    /**
     * Returns a page of device operations with items pending manual resolution
     *
     * @param [params.deviceId] Device identifier
     * @param [params.routerId] Router identifier
     * @param [params.type] Operation type
     * @param params.page Page number
     * @param params.pageSize Operations per page
     * @returns Page of failed device operations
     */
    getFailedDevices(params: Omit<DeviceOperationsQuery, "status">): Promise<OperationsPage<DeviceHistoryOperation>>;

    /**
     * Returns a page of FTP operations with their items
     *
     * @param [params.parentId] Parent operation identifier
     * @param [params.userId] User identifier
     * @param [params.type] Operation type
     * @param [params.status] Operation status
     * @param params.page Page number
     * @param params.pageSize Operations per page
     * @returns Page of FTP operations
     */
    getFtp(params: FtpOperationsQuery): Promise<OperationsPage<FtpOperationDetails>>;

    /**
     * Confirms that a failed device operation item was resolved manually
     *
     * @param params.id Operation identifier
     * @param params.itemId Failed item identifier
     * @param params.resolved Whether to confirm resolution
     */
    resolveOperationItem(params: ResolveDeviceOperationItem): Promise<void>;
}
