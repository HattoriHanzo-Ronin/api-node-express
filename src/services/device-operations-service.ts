import type {
    DeviceOperation,
    DeviceOperationId,
    DeviceOperationRead,
    DeviceOperationInsert,
    DeviceOperationStatus,
    DeviceOperationStatusRead,
    DeviceOperationStatusUpdate,
    DeviceOperationsFilter
} from "../types/device-operations/device-operations-model.js";

/**
 * Device operations service contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface DeviceOperationsService<Transaction> {
    /**
     * Returns an operation by its identifier
     *
     * @param params.id Operation identifier
     * @param [params.clientTx] Transaction for the read
     * @returns Operation or null
     */
    getById(params: DeviceOperationRead<Transaction>): Promise<DeviceOperation | null>;

    /**
     * Returns operations matching the filters
     *
     * @param [params.deviceId] Device identifier
     * @param [params.statuses] Operation statuses
     * @returns Matching operations in creation order
     */
    getAll(params: DeviceOperationsFilter): Promise<DeviceOperation[]>;

    /**
     * Inserts an operation
     *
     * @param params.clientTx Transaction
     * @param {DeviceOperationInsert<Transaction>["operation"]} params.operation Operation data
     * @returns Inserted operation identifier
     */
    insert(params: DeviceOperationInsert<Transaction>): Promise<DeviceOperationId>;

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
}
