import type { RequestHandler } from "express";
import type OperationsController from "../../controllers/operations-controller.js";

export type OperationsRouterDependencies = { operationsController: OperationsController; requireAuth: RequestHandler };
