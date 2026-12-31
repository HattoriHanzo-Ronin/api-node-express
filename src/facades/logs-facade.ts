import type { AuthUserParams } from "../types/auth/auth-facade.js";
import type { GetLogsParams, LogsResult } from "../types/log-records/logs-facade.js";

/**
 * Logs facade contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface LogsFacade {
    /**
     * Returns dates with their recorded events or a versioned log page
     *
     * @param params.authUser Authenticated user
     * @param params.service Logging service
     * @param [params.date] UTC log date
     * @param [params.page] Page number starting at one
     * @param [params.level] Log level filter
     * @param [params.event] Exact event name filter
     * @param [params.knownVersion] Previously read version
     * @returns Service version with date events, a log page or null when the page is unchanged
     */
    getLogs(params: GetLogsParams): Promise<LogsResult>;

    /**
     * Checks whether the authenticated user can read logs
     *
     * @param params.authUser Authenticated user
     */
    authorizeRead(params: AuthUserParams): void;

    /**
     * Stops monitoring log changes
     */
    stopWatching(): void;
}
