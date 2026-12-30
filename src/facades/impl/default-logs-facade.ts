import type LogsFacade from "../logs-facade.js";
import type { AuthUserParams } from "../../types/auth/auth-facade.js";
import type { GetLogsParams, LogsFacadeDependencies, LogWatcher } from "../../types/log-records/logs-facade.js";
import type { LogServiceParams } from "../../types/log-records/logs-service.js";
import { SOCKET_ENTITY, USER_ROLE } from "../../config/constants.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";
import ApiError from "../../utils/error/api-error.js";

const { admin } = USER_ROLE;
const { aclPermissionDenied, logsNotFound, logsReadFailed } = API_ERROR;

/**
 * Default logs facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultLogsFacade implements LogsFacade {
    private static readonly LOGGER = Logger.getLogger(DefaultLogsFacade);
    private static readonly CHECK_INTERVAL = 5_000;
    private readonly watchers = new Map<LogServiceParams["service"], LogWatcher>();

    constructor(private readonly dependencies: LogsFacadeDependencies) {}

    async getLogs({ authUser, ...params }: GetLogsParams) {
        this.authorizeRead({ authUser });
        const { service, date, page, level } = params;
        let dateUnavailable = false;
        try {
            const { logsService } = this.dependencies;
            const { dates, version } = await logsService.listLogDates({ service });
            dateUnavailable = date !== undefined && !dates.includes(date);
            this.watch({ service, version });
            const data = date === undefined ? dates : await logsService.readLogPage({ ...params, date });
            return { version, data };
        } catch (error) {
            if (error instanceof ApiError) {
                throw error;
            }

            const notFound = error instanceof Error && "code" in error && error.code === "ENOENT";
            if (!notFound || !dateUnavailable) {
                DefaultLogsFacade.LOGGER.error({
                    event: LOG_EVENT.logsReadFailed,
                    message: "Failed to read local logs",
                    context: `Service: ${service}${date ? `\nDate: ${date}\nPage: ${page ?? 1}\nLevel: ${level ?? "all"}` : ""}`,
                    error
                });
            }

            ApiError.handle([
                {
                    condition: notFound && dateUnavailable,
                    message: "No se encontraron registros",
                    status: 404,
                    apiError: logsNotFound,
                    cause: error
                }
            ]);
            throw new ApiError({
                message: "No se pudieron leer los registros",
                apiError: logsReadFailed,
                cause: error
            });
        }
    }

    authorizeRead({ authUser: { id, roles, scope } }: AuthUserParams) {
        ApiError.handle([
            {
                condition: !roles.some((role) => role === admin) || !scope?.includes(admin),
                execute: () => {
                    DefaultLogsFacade.LOGGER.warn({
                        event: LOG_EVENT.authorizationDenied,
                        message: "Authenticated user attempted to read restricted logs",
                        context: `User: ${id}`
                    });
                },
                message: "No tiene permisos para realizar esa acción",
                status: 403,
                apiError: aclPermissionDenied
            }
        ]);
    }

    stopWatching() {
        for (const { timer } of this.watchers.values()) {
            clearTimeout(timer);
        }

        this.watchers.clear();
    }

    private watch({ service, version }: LogServiceParams & Pick<LogWatcher, "version">): void {
        if (this.watchers.has(service)) {
            return;
        }

        const watcher: LogWatcher = { version, checkFailed: false };
        this.watchers.set(service, watcher);
        this.scheduleCheck({ service }, watcher);
    }

    private scheduleCheck({ service }: LogServiceParams, watcher: LogWatcher): void {
        if (this.watchers.get(service) !== watcher) {
            return;
        }

        watcher.timer = setTimeout(
            () => this.checkVersion({ service }, watcher),
            DefaultLogsFacade.CHECK_INTERVAL
        ).unref();
    }

    private async checkVersion({ service }: LogServiceParams, watcher: LogWatcher): Promise<void> {
        try {
            const version = await this.dependencies.logsService.getVersion({ service });
            if (this.watchers.get(service) !== watcher) {
                return;
            }

            watcher.checkFailed = false;
            if (version !== watcher.version) {
                watcher.version = version;
                this.dependencies.socketSessionsFacade.notify({
                    entity: SOCKET_ENTITY.logs,
                    data: { service, version }
                });
            }
        } catch (error) {
            if (this.watchers.get(service) === watcher && !watcher.checkFailed) {
                watcher.checkFailed = true;
                DefaultLogsFacade.LOGGER.warn({
                    event: LOG_EVENT.backgroundFailed,
                    message: "Log watcher failed",
                    context: `Service: ${service}`,
                    error
                });
            }
        } finally {
            this.scheduleCheck({ service }, watcher);
        }
    }
}
