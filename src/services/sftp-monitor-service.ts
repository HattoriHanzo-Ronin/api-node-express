import type {
    SftpMonitorError,
    SftpMonitorMessage,
    SftpMonitorReady,
    SftpMonitorSearch,
    SftpMonitorWait
} from "../types/sftp-monitor/sftp-monitor-service.js";

/**
 * SFTP monitor service contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface SftpMonitorService {
    /**
     * Updates monitor readiness
     *
     * @param params.ready Whether the monitor is connected
     */
    setReady(params: SftpMonitorReady): void;

    /**
     * Receives a monitor message
     *
     * @param params.message JSON message
     */
    receive(params: SftpMonitorMessage): void;

    /**
     * Checks monitor readiness and waits by default
     *
     * @param [params.signal] Cancellation signal
     * @param [params.wait] Whether to wait for the monitor instead of failing immediately
     */
    waitUntilReady(params?: SftpMonitorWait): Promise<void>;

    /**
     * Finds and consumes a matching monitor error
     *
     * @param params.userId User identifier
     * @param params.timestamp Time of the SFTP failure
     * @param params.error Error to find, or storage to match any storage error
     * @param [params.origin] Source path for EXDEV
     * @param [params.destination] Destination path for EXDEV
     * @param [params.includeStorage] Also matches storage errors during an EXDEV search
     * @returns Matching error or undefined
     */
    consume(params: SftpMonitorSearch): Promise<SftpMonitorError | undefined>;
}
