import type { WebSocket } from "ws";
import type SocketSessionsFacade from "../../facades/socket-sessions-facade.js";
import type LogsService from "../../services/logs-service.js";
import type { AuthUserParams } from "../auth/auth-facade.js";
import type { LogPageParams, LogServiceParams, VersionedLogPage } from "./logs-service.js";

export type LogsFacadeDependencies = {
    logsService: LogsService;
    socketSessionsFacade: SocketSessionsFacade<WebSocket>;
};
export type ListLogsParams = LogServiceParams & { date?: never; page?: never; level?: never; knownVersion?: string };
export type GetLogsParams = AuthUserParams & (ListLogsParams | LogPageParams);
export type LogsResult = { version: string; data: string[] | VersionedLogPage | null };

export type LogWatcher = { version: string; timer?: ReturnType<typeof setTimeout>; checkFailed: boolean };
