import type {
    ExecuteFtpOperationParams,
    ExecuteRequiredFtpOperationParams,
    FtpLockReservationParams,
    FtpLockReservationId,
    FtpHeldReservation,
    FtpLockTransferParams,
    FtpSessionUser,
    Release
} from "../../../../types/ftp/ftp-connection-manager.js";

/**
 * FTP connection manager contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface FtpConnectionManager<Client> {
    /**
     * Executes an FTP operation
     *
     * @param params.authUser Authenticated user
     * @param [params.operationId] Identifier of the operation holding a reservation
     * @param params.pool Operation connection type
     * @param [params.paths] Exclusively locked paths
     * @param [params.sharedPaths] Shared locked paths
     * @param [params.treePaths] Exclusively locked paths and their descendants
     * @param [params.skipLocked] Whether to omit the operation when a path is locked
     * @param [params.readOnly] Whether paths use shared locks
     * @param [params.transfer] Whether the operation reserves a transfer position
     * @param [params.onConnectionFailure] Callback when the connection closes
     * @param params.callback Operation
     * @returns Operation result, or undefined when the operation is omitted
     */
    execute<Result>(params: ExecuteRequiredFtpOperationParams<Client, Result>): Promise<Result>;
    execute<Result>(params: ExecuteFtpOperationParams<Client, Result>): Promise<Result | undefined>;

    /**
     * Returns whether a user session is active
     *
     * @param params.ownerId User identifier
     * @returns Whether the session is active
     */
    isActive(params: { ownerId: string }): boolean;

    /**
     * Registers authenticated user activity
     *
     * @param params.authUser Authenticated user
     */
    touch(params: { authUser: FtpSessionUser }): Promise<void>;

    /**
     * Locks paths for the lifetime of a transfer session
     *
     * @param params.authUser Authenticated user
     * @param [params.operationId] Identifier of the operation holding a reservation
     * @param params.paths Exclusively locked paths
     * @param params.sharedPaths Shared locked paths
     * @param params.treePaths Exclusively locked paths and their descendants
     * @param [params.sharedTreePaths] Shared locked paths and their descendants
     * @param [params.onConnectionFailure] Connection failure callback
     * @returns Lock release function
     */
    lockTransfer(params: FtpLockTransferParams): Promise<Release>;

    /**
     * Reserves paths for an operation and its steps
     *
     * @param params.operationId Operation identifier
     * @param params.authUser Authenticated user
     * @param params.paths Exclusively reserved paths
     * @param params.treePaths Exclusively reserved paths and descendants
     */
    reserveTransfer(params: FtpLockReservationParams): Promise<void>;

    /**
     * Associates acquired locks with an operation
     *
     * @param params.authUser Authenticated user
     * @param params.operationId Operation identifier
     * @param params.paths Locked paths
     * @param [params.sharedPaths] Paths held with shared locks
     * @param params.treePaths Locked paths and descendants
     * @param params.release Lock release function
     */
    holdTransfer(params: FtpHeldReservation): void;

    /**
     * Releases an operation's reserved paths
     *
     * @param params.authUser Authenticated user
     * @param params.operationId Operation identifier
     */
    releaseReservation(params: FtpLockReservationId): void;

    /**
     * Closes every managed FTP connection
     */
    closeAll(): Promise<void>;
}
