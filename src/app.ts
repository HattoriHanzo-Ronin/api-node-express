import express from "express";
import Middlewares from "./middlewares/middlewares.js";
import createFtpRouter from "./routes/ftp-router.js";
import createWhitelistRouter from "./routes/whitelist-router.js";
import createDevicesRouter from "./routes/devices-router.js";
import createOperationsRouter from "./routes/operations-router.js";
import createLogsRouter from "./routes/logs-router.js";
import createUsersRouter from "./routes/users-router.js";
import createAuthRouter from "./routes/auth-router.js";
import createSocketSessionsRouter from "./routes/socket-sessions-router.js";
import type { Express } from "express";
import type { AppDependencies } from "./types/app/app.js";

/**
 * Creates the application
 *
 * @param params.ftpController FTP controller
 * @param params.whitelistController Whitelist controller
 * @param params.devicesController Devices controller
 * @param params.operationsController Operations controller
 * @param params.logsController Logs controller
 * @param params.usersController Users controller
 * @param params.authController Authentication controller
 * @param params.socketSessionsController Socket sessions controller
 * @param params.accessTokenProvider Access token provider
 * @returns Configured Express application
 */
export default function createApp({
    ftpController,
    whitelistController,
    devicesController,
    operationsController,
    logsController,
    usersController,
    authController,
    socketSessionsController,
    accessTokenProvider
}: AppDependencies): Express {
    const app = express();
    const { json, errorHandler, routeNotFound, requireAuth: createRequireAuth } = Middlewares;
    const requireAuth = createRequireAuth({ accessTokenProvider });

    app.disable("x-powered-by");

    app.use(json());

    app.use("/auth", createAuthRouter({ authController, requireAuth }));
    app.use("/socket-sessions", createSocketSessionsRouter({ socketSessionsController, requireAuth }));
    app.use("/ftp", createFtpRouter({ ftpController, requireAuth }));

    app.use("/whitelist", createWhitelistRouter({ whitelistController, requireAuth }));
    app.use("/devices", createDevicesRouter({ devicesController, requireAuth }));
    app.use("/operations", createOperationsRouter({ operationsController, requireAuth }));
    app.use("/api/logs", createLogsRouter({ logsController, requireAuth }));
    app.use("/users", createUsersRouter({ usersController, requireAuth }));

    app.use(routeNotFound, errorHandler);

    return app;
}
