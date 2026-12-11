import type ConnectionsFacade from "../../facades/connections-facade.js";
import type DeviceOperationsFacade from "../../facades/device-operations-facade.js";
import type FtpOperationsFacade from "../../facades/ftp-operations-facade.js";
import type { DevicesFacadeDependencies } from "../devices/default-devices-facade.js";

export type OperationsFacadeDependencies<Transaction> = {
    connectionsFacade: ConnectionsFacade<Transaction>;
    deviceOperationsFacade: DeviceOperationsFacade<Transaction>;
    ftpOperationsFacade: FtpOperationsFacade<Transaction>;
    tx: DevicesFacadeDependencies<Transaction>["tx"];
};
