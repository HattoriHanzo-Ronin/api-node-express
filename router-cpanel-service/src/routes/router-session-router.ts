import { Router } from "express";
import type { RouterSessionRouterDependencies } from "../types/router-session/router-session-router.js";
import Middlewares from "../middlewares/middlewares.js";

export default function createRouterSessionRouter({
    routerSessionController
}: RouterSessionRouterDependencies): Router {
    const router = Router();
    const { routeNotFound } = Middlewares;

    router.post("/", routerSessionController.create);
    router.post("/:sessionId/navigation", routerSessionController.navigate);

    router.delete("/:sessionId", routerSessionController.delete);

    router.use(routeNotFound);

    return router;
}
