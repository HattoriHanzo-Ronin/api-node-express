import type {
    DeviceOperationDetails,
    DeviceOperationInput,
    DeviceOperationItemsMapping,
    DeviceOperationMapping
} from "../types/device-operations/device-operations-mapper.js";
import type { DeviceOperationWrite } from "../types/device-operations/device-operations-model.js";
import type { DeviceOperationItemsWrite } from "../types/device-operations/device-operation-items-model.js";

/**
 * Device operations mapper contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface DeviceOperationsMapper {
    /**
     * Serializes the requested device changes for persistence
     *
     * @param params.device_id Device identifier
     * @param params.type Operation type
     * @param [params.device_data] Requested device changes
     * @returns Operation data with serialized changes
     */
    toOperationPersistence(params: DeviceOperationInput): DeviceOperationWrite;

    /**
     * Maps operation items for persistence in their requested order
     *
     * @param params.operationId Operation identifier
     * @param params.items Operation items
     * @returns Items with their operation identifier and zero-based position
     */
    toPersistence(params: DeviceOperationItemsMapping): DeviceOperationItemsWrite;

    /**
     * Maps an operation and its items
     *
     * @param {DeviceOperationMapping["operation"]} params.operation Operation data
     * @param params.items Operation items
     * @returns Operation with its items
     */
    toDomain(params: DeviceOperationMapping): DeviceOperationDetails;
}
