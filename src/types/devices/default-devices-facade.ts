import type { WebSocket } from "ws";
import type DevicesService from "../../services/devices-service.js";
import type WhitelistService from "../../services/whitelist-service.js";
import type DevicesMapper from "../../mappers/devices-mapper.js";
import type DataVersionsFacade from "../../facades/data-versions-facade.js";
import type ConnectionsFacade from "../../facades/connections-facade.js";
import type SocketSessionsFacade from "../../facades/socket-sessions-facade.js";
import type RouterCpanel from "../../utils/devices-routers/cpanel/router-cpanel.js";
import type RouterAutomation from "../../utils/devices-routers/automation/router-automation.js";
import type DeviceOperationsFacade from "../../facades/device-operations-facade.js";
import type { DevicesMapperDependencies } from "./default-devices-mapper.js";
import type { Device } from "./devices-facade.js";
import type { Device as DeviceModel, DeviceId } from "./devices-model.js";
import type { DeviceMapperSource, RouterAutomationSource } from "./devices-mapper.js";
import type { DEVICE_OPERATION_TYPE } from "../../config/constants.js";
import type { ConnectionData } from "../connections/connections-model.js";
import type {
    DeviceOperationItem,
    DeviceOperationItemAction,
    DeviceOperationItemWrite
} from "../device-operations/device-operation-items-model.js";
import type { DeviceOperation, DeviceOperationId } from "../device-operations/device-operations-model.js";
import type { DeviceOperationData, DeviceOperationInput } from "../device-operations/device-operations-mapper.js";

export type DevicesFacadeDependencies<Transaction> = {
    devicesService: DevicesService<Transaction>;
    whitelistService: WhitelistService<Transaction>;
    deviceOperationsFacade: DeviceOperationsFacade<Transaction>;
    devicesMapper: DevicesMapper;
    dataVersionsFacade: DataVersionsFacade<Transaction>;
    connectionsFacade: ConnectionsFacade<Transaction>;
    routerAutomation: DevicesMapperDependencies["routerAutomation"];
    routerCpanel: RouterCpanel;
    socketSessionsFacade: SocketSessionsFacade<WebSocket>;
    tx: <Result>(callback: (clientTx: Transaction) => Result | Promise<Result>) => Promise<Result>;
};
export type WhitelistMutationType = (typeof DEVICE_OPERATION_TYPE)["whitelistCreate" | "whitelistDelete"];

export type DeviceMutationType = (typeof DEVICE_OPERATION_TYPE)["update" | "delete"] | WhitelistMutationType;

export type DeviceRouterAction = Pick<DeviceOperationItemWrite, "router_id" | "ctype" | "key"> & {
    action: DeviceOperationItemAction;
};

export type DeviceRouterItems = {
    items: DeviceOperationItem[];
    routers: RouterAutomationSource[];
    connections?: DeviceOperationData["connections"];
};

export type DeviceRouterItem = DeviceOperationItem & { mac: ConnectionData["mac"] | null };

export type DeviceRouterPlan = {
    routers: RouterAutomationSource[];
    connections: ConnectionData[];
    nameChanged: boolean;
};

export type DeviceMutation<Transaction, Result> = {
    onPrepared?: (id: string) => void;
    operation: Omit<DeviceOperationInput, "type"> & { type: DeviceMutationType };
    oldName: DeviceModel["name"];
    routers: RouterAutomationSource[];
    actions: DeviceRouterAction[];
    execute: (clientTx: Transaction) => Promise<Result>;
};

export type DeviceMutationResult<Result> = { result: Result; versions: Record<string, string> };

export type DeviceUpdateWrite<Transaction> = {
    clientTx: Transaction;
    data: DeviceOperationData;
    previous: Device;
};

export type DeviceDeleteWrite<Transaction> = DeviceId & { clientTx: Transaction; persisted: boolean };

export type WhitelistWrite<Transaction> = {
    clientTx: Transaction;
    type: WhitelistMutationType;
    mac: ConnectionData["mac"];
    item: Pick<DeviceRouterAction, "router_id" | "key">;
};

export type RouterMutation<Result> = {
    deviceId: DeviceId["id"];
    routerIds: string[];
    execute: () => Promise<Result>;
};

export type DeviceRouterAutomations = {
    routers: RouterAutomationSource[];
    automations: Map<string, RouterAutomation>;
};

export type DeviceReconciliation = DeviceRouterAutomations & {
    operation: DeviceOperationId & Pick<DeviceOperation, "device_id">;
    oldName: DeviceModel["name"];
    newName: DeviceModel["name"];
    items: DeviceRouterItem[];
    mode: "restore" | "resume";
};

export type PersistedDeviceMutation<Transaction, Result> = Omit<DeviceReconciliation, "mode"> & {
    type: DeviceMutationType;
    execute: DeviceMutation<Transaction, Result>["execute"];
    apply?: () => Promise<void>;
};

export type DeviceRollbackFailure = { cause: unknown; affectedRouters: string };

export type MapDeviceResult = { id: string; result: DeviceMapperSource };
export type MapDevicesResult = { id?: never; result: DeviceModel[] };
