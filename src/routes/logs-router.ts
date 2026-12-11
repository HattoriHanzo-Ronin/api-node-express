import { Router } from "express";
import type { LogsRouterDependencies } from "../types/log-records/logs-router.js";
import Middlewares from "../middlewares/middlewares.js";
import { USER_ROLE } from "../config/constants.js";

export default function createLogsRouter({ logsController, requireAuth }: LogsRouterDependencies) {
    const router = Router();
    const { admin } = USER_ROLE;
    const { authorizedRoles, routeNotFound } = Middlewares;
    const requireAdmin = authorizedRoles([admin]);

    router.head("/", requireAuth, requireAdmin, logsController.methodNotAllowed);

    router.get("/", requireAuth, requireAdmin, logsController.getLogs);

    router.all("/", requireAuth, requireAdmin, logsController.methodNotAllowed);

    router.use(routeNotFound);

    return router;
}
