import type {
    DeviceOperationsHandler,
    FtpOperationsHandler,
    OperationsControllerDependencies,
    ResolveDeviceOperationItemHandler
} from "../types/operations/operations-controller.js";
import {
    DEVICE_OPERATIONS_QUERY_SCHEMA,
    FAILED_DEVICE_OPERATIONS_QUERY_SCHEMA,
    FTP_OPERATIONS_QUERY_SCHEMA,
    DEVICE_OPERATION_ITEM_PARAMS_SCHEMA,
    RESOLVE_DEVICE_OPERATION_ITEM_SCHEMA
} from "../schemas/operations-schema.js";
import ZodUtils from "../utils/zod-utils.js";

const { validateData } = ZodUtils;

/**
 * Operations controller
 *
 * @author HattoriHanzo-Ronin
 */
export default class OperationsController {
    private readonly operationsFacade: OperationsControllerDependencies["operationsFacade"];

    constructor({ operationsFacade }: OperationsControllerDependencies) {
        this.operationsFacade = operationsFacade;
    }

    getDevices: DeviceOperationsHandler = async ({ query }, res) => {
        const { version, page } = await this.operationsFacade.getDevices(
            validateData(query, DEVICE_OPERATIONS_QUERY_SCHEMA)
        );
        res.set("Data-Version", version).json(page);
    };

    getFailedDevices: DeviceOperationsHandler = async ({ query }, res) => {
        const { version, page } = await this.operationsFacade.getFailedDevices(
            validateData(query, FAILED_DEVICE_OPERATIONS_QUERY_SCHEMA)
        );
        res.set("Data-Version", version).json(page);
    };

    getFtp: FtpOperationsHandler = async ({ query }, res) => {
        const { version, page } = await this.operationsFacade.getFtp(validateData(query, FTP_OPERATIONS_QUERY_SCHEMA));
        res.set("Data-Version", version).json(page);
    };

    resolveOperationItem: ResolveDeviceOperationItemHandler = async ({ params, body }, res) => {
        const { id, itemId } = validateData(params, DEVICE_OPERATION_ITEM_PARAMS_SCHEMA);
        const { resolved } = validateData(body, RESOLVE_DEVICE_OPERATION_ITEM_SCHEMA);
        await this.operationsFacade.resolveOperationItem({ id, itemId, resolved });
        res.status(204).send();
    };
}
