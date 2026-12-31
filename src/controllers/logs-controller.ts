import type { Response } from "express";
import type { LogsControllerDependencies, LogsHandler, LogsResponse } from "../types/log-records/logs-controller.js";
import logQuerySchema from "../schemas/logs-schema.js";
import API_ERROR from "../config/errors.js";
import ApiError from "../utils/error/api-error.js";
import ZodUtils from "../utils/zod-utils.js";

const { validateData } = ZodUtils;
const { validationFailed, logsNotFound, logsReadFailed } = API_ERROR;

/**
 * Logs controller
 *
 * @author HattoriHanzo-Ronin
 */
export default class LogsController {
    private static readonly QUERY_ERRORS = Object.freeze({
        [validationFailed]: "Invalid log query",
        [logsNotFound]: "Logs not found",
        [logsReadFailed]: "Unable to read local logs"
    } as const);

    private readonly logsFacade: LogsControllerDependencies["logsFacade"];

    constructor({ logsFacade }: LogsControllerDependencies) {
        this.logsFacade = logsFacade;
    }

    getLogs: LogsHandler = async ({ query, headers, user: authUser }, res) => {
        const knownVersion = headers["if-none-match"]?.match(/^"([^"]+)"$/)?.[1];
        try {
            const { service, date, page, level, event } = validateData(query, logQuerySchema);
            const { version, data } = await this.logsFacade.getLogs(
                date === undefined
                    ? { authUser, service }
                    : { authUser, service, date, page, level, event, knownVersion }
            );
            res.set("Data-Version", version);
            if (data === null) {
                res.status(304)
                    .set({ "Cache-Control": "no-store", ETag: `"${knownVersion}"` })
                    .end();
                return;
            }

            if (Array.isArray(data)) {
                LogsController.sendResponse(res, data);
                return;
            }

            const { version: etag, ...pageData } = data;
            res.set("ETag", `"${etag}"`);
            LogsController.sendResponse(res, pageData);
        } catch (error) {
            if (
                error instanceof ApiError &&
                (error.code === validationFailed || error.code === logsNotFound || error.code === logsReadFailed)
            ) {
                res.status(error.status);
                LogsController.sendResponse(res, { error: LogsController.QUERY_ERRORS[error.code] });
                return;
            }

            throw error;
        }
    };

    methodNotAllowed: LogsHandler = ({ user: authUser }, res) => {
        this.logsFacade.authorizeRead({ authUser });
        res.status(405).set("Allow", "GET");
        LogsController.sendResponse(res, { error: "Method not allowed" });
    };

    private static sendResponse(res: Response<LogsResponse>, data: LogsResponse): void {
        res.set({
            "Cache-Control": "no-store",
            "Content-Type": "application/json; charset=utf-8",
            "Cross-Origin-Resource-Policy": "same-origin"
        }).end(JSON.stringify(data));
    }
}
