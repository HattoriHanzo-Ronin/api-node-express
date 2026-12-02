import type FtpController from "../../src/controllers/ftp-controller.js";
import type { RequestHandler } from "express";

export type FtpRouterController = Pick<FtpController, keyof FtpController>;

export type SocketSessionsRouterController = {
    create: RequestHandler;
    refresh: RequestHandler;
    close: RequestHandler;
};
