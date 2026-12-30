import type {
    DeviceOperationItem,
    DeviceOperationItemId,
    DeviceOperationInsertedItem,
    DeviceOperationItemsByOperations,
    DeviceOperationItemsInsert,
    DeviceOperationItemStatusUpdate
} from "../types/device-operations/device-operation-items-model.js";

/**
 * Device operation items service contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface DeviceOperationItemsService<Transaction> {
    /**
     * Returns items for the specified operations
     *
     * @param params.operationIds Operation identifiers
     * @param [params.clientTx] Transaction for the read
     * @returns Items ordered by position within each operation
     */
    getByOperations(params: DeviceOperationItemsByOperations<Transaction>): Promise<DeviceOperationItem[]>;

    /**
     * Inserts operation items
     *
     * @param params.clientTx Transaction
     * @param params.items At least one operation item to insert
     * @returns Inserted item identifiers and positions
     */
    insertMany(params: DeviceOperationItemsInsert<Transaction>): Promise<DeviceOperationInsertedItem[]>;

    /**
     * Updates an item status
     *
     * @param params.id Item identifier
     * @param params.status Item status
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item identifier or null
     */
    updateStatus(params: DeviceOperationItemStatusUpdate<Transaction>): Promise<DeviceOperationItemId | null>;
}
