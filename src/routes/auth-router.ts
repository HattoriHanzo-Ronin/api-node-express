import { Router } from "express";
import Middlewares from "../middlewares/middlewares.js";
import type { AuthRouterDependencies } from "../types/auth/auth-router.js";

export default function createAuthRouter({ authController, requireAuth }: AuthRouterDependencies) {
    const router = Router();
    const { routeNotFound } = Middlewares;

    router.post("/", authController.login);
    router.post("/refresh", authController.refresh);

    router.delete("/", requireAuth, authController.logout);

    router.use(routeNotFound);

    return router;
}
