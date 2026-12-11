import type { WebSocket } from "ws";
import type ConnectionsFacade from "../../facades/connections-facade.js";
import type DataVersionsFacade from "../../facades/data-versions-facade.js";
import type DeviceOperationsFacade from "../../facades/device-operations-facade.js";
import type FtpOperationsFacade from "../../facades/ftp-operations-facade.js";
import type SocketSessionsFacade from "../../facades/socket-sessions-facade.js";
import type { DevicesFacadeDependencies } from "../devices/default-devices-facade.js";

export type OperationsFacadeDependencies<Transaction> = {
    connectionsFacade: ConnectionsFacade<Transaction>;
    dataVersionsFacade: DataVersionsFacade<Transaction>;
    deviceOperationsFacade: DeviceOperationsFacade<Transaction>;
    ftpOperationsFacade: FtpOperationsFacade<Transaction>;
    socketSessionsFacade: SocketSessionsFacade<WebSocket>;
    tx: DevicesFacadeDependencies<Transaction>["tx"];
};
