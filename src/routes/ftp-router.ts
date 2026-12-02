import { Router } from "express";
import type { FtpRouterDependencies } from "../types/ftp/ftp-router.js";
import Middlewares from "../middlewares/middlewares.js";
import { USER_ROLE } from "../config/constants.js";

export default function createFtpRouter({ ftpController, requireAuth }: FtpRouterDependencies) {
    const router = Router();
    const { ftp } = USER_ROLE;
    const { authorizedRoles, multipart, routeNotFound } = Middlewares;

    router.get("/media/:id", ftpController.streamMedia);
    router.get("/", requireAuth, authorizedRoles([ftp]), ftpController.dir);
    router.get("/thumbnail/:name", requireAuth, authorizedRoles([ftp]), ftpController.getThumbnail);
    router.get("/downloads/:id/entries", requireAuth, authorizedRoles([ftp]), ftpController.downloadEntry);

    router.post("/mkdir", requireAuth, authorizedRoles([ftp]), ftpController.makeDir);
    router.post("/copy", requireAuth, authorizedRoles([ftp]), ftpController.copy);
    router.post("/move", requireAuth, authorizedRoles([ftp]), ftpController.move);
    router.post("/rename", requireAuth, authorizedRoles([ftp]), ftpController.rename);
    router.post("/uploads", requireAuth, authorizedRoles([ftp]), ftpController.createUpload);
    router.post("/uploads/:id/complete", requireAuth, authorizedRoles([ftp]), ftpController.completeUpload);
    router.post("/downloads", requireAuth, authorizedRoles([ftp]), ftpController.createDownload);

    router.put("/uploads/:id/entries", requireAuth, authorizedRoles([ftp]), multipart(), ftpController.uploadEntry);

    router.delete("/uploads/:id", requireAuth, authorizedRoles([ftp]), ftpController.cancelTransfer);
    router.delete("/downloads/:id", requireAuth, authorizedRoles([ftp]), ftpController.cancelTransfer);
    router.delete("/", requireAuth, authorizedRoles([ftp]), ftpController.delete);

    router.use(routeNotFound);

    return router;
}
