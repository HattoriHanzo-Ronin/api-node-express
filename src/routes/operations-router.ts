import { Router } from "express";
import type { OperationsRouterDependencies } from "../types/operations/operations-router.js";
import Middlewares from "../middlewares/middlewares.js";
import { USER_ROLE } from "../config/constants.js";

export default function createOperationsRouter({ operationsController, requireAuth }: OperationsRouterDependencies) {
    const router = Router();
    const { admin, ftp, net } = USER_ROLE;
    const { authorizedRoles, routeNotFound } = Middlewares;
    const requireAdmin = authorizedRoles([admin]);
    const requireNet = authorizedRoles([net]);

    router.get("/devices", requireAuth, requireAdmin, requireNet, operationsController.getDevices);
    router.get("/devices/failed", requireAuth, requireNet, operationsController.getFailedDevices);
    router.get("/ftp", requireAuth, requireAdmin, authorizedRoles([ftp]), operationsController.getFtp);

    router.put("/devices/:id/items/:itemId", requireAuth, requireNet, operationsController.resolveOperationItem);

    router.patch("/devices/:id/items/:itemId", requireAuth, requireNet, operationsController.resolveOperationItem);

    router.use(routeNotFound);

    return router;
}
