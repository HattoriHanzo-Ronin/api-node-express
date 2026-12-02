import { Router } from "express";
import type { DevicesRouterDependencies } from "../types/devices/devices-router.js";
import Middlewares from "../middlewares/middlewares.js";
import { USER_ROLE } from "../config/constants.js";

export default function createDevicesRouter({ devicesController, requireAuth }: DevicesRouterDependencies) {
    const devicesRouter = Router();
    const { net } = USER_ROLE;
    const { authorizedRoles, routeNotFound } = Middlewares;

    devicesRouter.get("/", requireAuth, authorizedRoles([net]), devicesController.getAll);
    devicesRouter.get("/allowed/:id", requireAuth, authorizedRoles([net]), devicesController.getAllowedDevices);
    devicesRouter.get("/notallowed/:id", requireAuth, authorizedRoles([net]), devicesController.getNotAllowedDevices);

    devicesRouter.post("/", requireAuth, authorizedRoles([net]), devicesController.create);
    devicesRouter.post("/:routerId/cpanel", requireAuth, authorizedRoles([net]), devicesController.createRouterCpanel);
    devicesRouter.post(
        "/cpanel/:sessionId/navigation",
        requireAuth,
        authorizedRoles([net]),
        devicesController.navigateRouterCpanel
    );

    devicesRouter.put("/", requireAuth, authorizedRoles([net]), devicesController.update);

    devicesRouter.patch("/", requireAuth, authorizedRoles([net]), devicesController.update);

    devicesRouter.delete("/:id", requireAuth, authorizedRoles([net]), devicesController.delete);
    devicesRouter.delete(
        "/cpanel/:sessionId",
        requireAuth,
        authorizedRoles([net]),
        devicesController.closeRouterCpanel
    );

    devicesRouter.use(routeNotFound);

    return devicesRouter;
}
