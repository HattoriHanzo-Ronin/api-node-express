import type {
    LogDateListing,
    LogPageParams,
    LogServiceParams,
    VersionedLogPage
} from "../types/log-records/logs-service.js";

/**
 * Logs service contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface LogsService {
    /**
     * Returns available UTC dates with their recorded events and the service version
     *
     * @param params.service Logging service
     * @returns Log dates in YYYY-MM-DD format newest first, unique event names and service version
     */
    listLogDates(params: LogServiceParams): Promise<LogDateListing>;

    /**
     * Returns the version of a service's log files
     *
     * @param params.service Logging service
     * @returns Log version
     */
    getVersion(params: LogServiceParams): Promise<string>;

    /**
     * Returns up to ten matching log records, newest first
     *
     * @param params.service Logging service
     * @param params.date UTC log date
     * @param [params.page] Page number starting at one
     * @param [params.level] Log level filter
     * @param [params.event] Exact event name filter
     * @param [params.knownVersion] Previously read version
     * @returns Log page and version or null when unchanged
     */
    readLogPage(params: LogPageParams): Promise<VersionedLogPage | null>;
}
