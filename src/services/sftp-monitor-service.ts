import type {
    SftpMonitorError,
    SftpMonitorMessage,
    SftpMonitorReady,
    SftpMonitorSearch,
    SftpMonitorWait
} from "../types/sftp-monitor/sftp-monitor-service.js";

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
     * Waits for the monitor to become available
     *
     * @param params.signal Optional cancellation signal
     * @returns Promise resolved when the monitor is ready
     */
    waitUntilReady(params?: SftpMonitorWait): Promise<void>;

    /**
     * Finds and consumes a matching monitor error
     *
     * @param params.userId User identifier
     * @param params.timestamp Time of the SFTP failure
     * @param params.error Error to find
     * @param params.origin Source path for EXDEV
     * @param params.destination Destination path for EXDEV
     * @returns Matching error or undefined
     */
    consume(params: SftpMonitorSearch): Promise<SftpMonitorError | undefined>;
}
