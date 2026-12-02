import { Router } from "express";
import type { UsersRouterDependencies } from "../types/users/users-router.js";
import { USER_ROLE } from "../config/constants.js";
import Middlewares from "../middlewares/middlewares.js";

export default function createUsersRouter({ usersController, requireAuth }: UsersRouterDependencies) {
    const router = Router();
    const { admin } = USER_ROLE;
    const { authorizedRoles, routeNotFound } = Middlewares;

    router.get("/", requireAuth, authorizedRoles([admin]), usersController.getAll);
    router.get("/:id", requireAuth, authorizedRoles([admin]), usersController.getById);

    router.post("/", requireAuth, authorizedRoles([admin]), usersController.create);

    router.patch("/", requireAuth, usersController.update);
    router.patch("/password", requireAuth, usersController.changePassword);

    router.put("/", requireAuth, usersController.update);
    router.put("/password", requireAuth, usersController.changePassword);

    router.delete("/:id", requireAuth, authorizedRoles([admin]), usersController.delete);

    router.use(routeNotFound);

    return router;
}
