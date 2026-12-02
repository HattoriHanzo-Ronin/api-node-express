import type { SocketSessionsRouterDependencies } from "../types/socket-sessions/socket-sessions-router.js";
import { Router } from "express";
import Middlewares from "../middlewares/middlewares.js";

export default function createSocketSessionsRouter({
    socketSessionsController,
    requireAuth
}: SocketSessionsRouterDependencies) {
    const socketSessionsRouter = Router();
    const { routeNotFound } = Middlewares;

    socketSessionsRouter.post("/", requireAuth, socketSessionsController.create);
    socketSessionsRouter.post("/:id/refresh", requireAuth, socketSessionsController.refresh);

    socketSessionsRouter.delete("/:id", requireAuth, socketSessionsController.close);

    socketSessionsRouter.use(routeNotFound);

    return socketSessionsRouter;
}
