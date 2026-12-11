import type { RequestHandler } from "express";
import type OperationsFacade from "../../facades/operations-facade.js";
import type { ResolveDeviceOperationItem } from "../device-operations/device-operations-facade.js";
import type { FtpOperationDetails } from "../ftp-operations/ftp-operations-mapper.js";
import type { DeviceHistoryOperation } from "./operations-facade.js";
import type { OperationsPage } from "./operations-pagination.js";

export type OperationsControllerDependencies = { operationsFacade: OperationsFacade };

export type DeviceOperationsHandler = RequestHandler<Record<string, never>, OperationsPage<DeviceHistoryOperation>>;

export type FtpOperationsHandler = RequestHandler<Record<string, never>, OperationsPage<FtpOperationDetails>>;

export type ResolveDeviceOperationItemHandler = RequestHandler<
    Omit<ResolveDeviceOperationItem, "resolved">,
    void,
    Pick<ResolveDeviceOperationItem, "resolved">
>;
