import type { RequestHandler } from "express";
import type LogsFacade from "../../facades/logs-facade.js";
import type { LogDateEvents, LogPage } from "./logs-service.js";

export type LogsControllerDependencies = { logsFacade: LogsFacade };
export type LogsResponse = LogDateEvents[] | LogPage | { error: string };
export type LogsHandler = RequestHandler<Record<string, never>, LogsResponse>;
