import type { RequestHandler } from "express";
import type LogsController from "../../controllers/logs-controller.js";

export type LogsRouterDependencies = { logsController: LogsController; requireAuth: RequestHandler };
