import type {
    DeviceOperationId,
    DeviceOperationRead,
    DeviceOperationsFilter,
    DeviceOperationStatus,
    DeviceOperationStatusRead,
    DeviceOperationStatusUpdate
} from "../types/device-operations/device-operations-model.js";
import type {
    DeviceOperationItemId,
    DeviceOperationItemStatusUpdate
} from "../types/device-operations/device-operation-items-model.js";
import type {
    DeviceOperationCreate,
    DeviceOperationCreated
} from "../types/device-operations/device-operations-facade.js";
import type { DeviceOperationDetails } from "../types/device-operations/device-operations-mapper.js";

/**
 * Device operations facade contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface DeviceOperationsFacade<Transaction> {
    /**
     * Returns an operation with its items
     *
     * @param params.id Operation identifier
     * @param [params.clientTx] Transaction for the read
     * @returns Operation with its items or null
     */
    getById(params: DeviceOperationRead<Transaction>): Promise<DeviceOperationDetails | null>;

    /**
     * Returns operations and their items matching the filters
     *
     * @param [params.deviceId] Device identifier
     * @param [params.statuses] Operation statuses
     * @returns Matching operations in creation order
     */
    getAll(params: DeviceOperationsFilter): Promise<DeviceOperationDetails[]>;

    /**
     * Creates an operation and its items within the same transaction
     *
     * @param params.clientTx Transaction
     * @param {DeviceOperationCreate<Transaction>["operation"]} params.operation Operation data
     * @param params.items At least one operation item in execution order
     * @returns Created operation and item identifiers
     */
    create(params: DeviceOperationCreate<Transaction>): Promise<DeviceOperationCreated>;

    /**
     * Reads an operation status after any competing transaction finishes
     *
     * @param params.id Operation identifier
     * @param params.clientTx Transaction
     * @returns Operation status or null if the operation was deleted
     */
    getStatusForUpdate(params: DeviceOperationStatusRead<Transaction>): Promise<DeviceOperationStatus | null>;

    /**
     * Updates an operation status
     *
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @param [params.clientTx] Transaction for the update
     * @returns Updated operation identifier or null
     */
    updateStatus(params: DeviceOperationStatusUpdate<Transaction>): Promise<DeviceOperationId | null>;

    /**
     * Updates an item status
     *
     * @param params.id Item identifier
     * @param params.status Item status
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item identifier or null
     */
    updateItemStatus(params: DeviceOperationItemStatusUpdate<Transaction>): Promise<DeviceOperationItemId | null>;
}
