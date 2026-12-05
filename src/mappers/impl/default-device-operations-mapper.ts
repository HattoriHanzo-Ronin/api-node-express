import type {
    DeviceOperationData,
    DeviceOperationDetails,
    DeviceOperationInput,
    DeviceOperationItemInput,
    DeviceOperationItemsMapping,
    DeviceOperationMapping
} from "../../types/device-operations/device-operations-mapper.js";
import type { DeviceOperationWrite } from "../../types/device-operations/device-operations-model.js";
import type {
    DeviceOperationItemWrite,
    DeviceOperationItemsWrite
} from "../../types/device-operations/device-operation-items-model.js";

/**
 * Default device operations mapper
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDeviceOperationsMapper {
    static toOperationPersistence({ device_data, ...operation }: DeviceOperationInput): DeviceOperationWrite {
        return { ...operation, device_data: device_data ? JSON.stringify(device_data) : null };
    }

    static toPersistence({
        operationId,
        items: [first, ...remaining]
    }: DeviceOperationItemsMapping): DeviceOperationItemsWrite {
        return [
            DefaultDeviceOperationsMapper.toPersistenceItem(first, operationId, 0),
            ...remaining.map((item, index) => {
                return DefaultDeviceOperationsMapper.toPersistenceItem(item, operationId, index + 1);
            })
        ];
    }

    static toDomain({
        operation: { device_data, ...operation },
        items
    }: DeviceOperationMapping): DeviceOperationDetails {
        const data = device_data === null ? null : (JSON.parse(device_data) as DeviceOperationData);
        return { ...operation, device_data: data, items };
    }

    private static toPersistenceItem(
        { router_id, action = null, ctype, key = null }: DeviceOperationItemInput,
        operation_id: DeviceOperationItemWrite["operation_id"],
        position: DeviceOperationItemWrite["position"]
    ): DeviceOperationItemWrite {
        return { operation_id, router_id, action, ctype, key, position };
    }
}
