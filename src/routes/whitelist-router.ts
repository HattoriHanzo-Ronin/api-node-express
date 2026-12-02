import { Router } from "express";
import type { WhitelistRouterDependencies } from "../types/whitelist/whitelist-router.js";
import Middlewares from "../middlewares/middlewares.js";
import { USER_ROLE } from "../config/constants.js";

export default function createWhitelistRouter({ whitelistController, requireAuth }: WhitelistRouterDependencies) {
    const whitelistRouter = Router();
    const { net } = USER_ROLE;
    const { authorizedRoles, routeNotFound } = Middlewares;

    whitelistRouter.post("/:id", requireAuth, authorizedRoles([net]), whitelistController.create);

    whitelistRouter.delete("/:id", requireAuth, authorizedRoles([net]), whitelistController.delete);

    whitelistRouter.use(routeNotFound);

    return whitelistRouter;
}
