import type {
    FtpCompleteUploadParams,
    FtpCreateUploadParams,
    FtpDeleteParams,
    FtpDirectoryListParams,
    FtpDownloadParams,
    FtpDownloadSession,
    FtpEntriesParams,
    FtpEntry,
    FtpCopyParams,
    FtpMakeDirParams,
    FtpMediaParams,
    FtpMoveExecutionParams,
    FtpRestoreMoveParams,
    FtpMoveReservationParams,
    FtpMovePending,
    FtpFinishMoveParams,
    FtpOwnerParams,
    FtpRenameParams,
    FtpThumbnailsParams,
    FtpTransferParams,
    FtpUploadParams,
    FtpUploadSession,
    FtpUploadRollbackResult
} from "../types/ftp/ftp-service.js";

/**
 * FTP service contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface FtpService<MediaStream, DownloadStream, UploadFile, Thumbnail, SourceEntry> {
    /**
     * Returns whether a user session is active
     *
     * @param params.ownerId User identifier
     * @returns Whether the session is active
     */
    isSessionActive(params: FtpOwnerParams): boolean;

    /**
     * Returns a directory's entries
     *
     * @param params.dir Directory path
     * @param params.authUser Authenticated user
     * @param [params.watcher] Whether the request is a background watch
     * @param [params.pool] Pool used by the operation requesting the listing
     * @param [params.onConnectionFailure] Callback when the connection closes
     * @returns Directory entries or undefined if skipped
     */
    dir(params: FtpDirectoryListParams & { watcher?: false }): Promise<SourceEntry[]>;
    dir(params: FtpDirectoryListParams): Promise<SourceEntry[] | undefined>;

    /**
     * Generates thumbnails for directory entries
     *
     * @param params.dir Directory path
     * @param params.names File names
     * @param params.authUser Authenticated user
     * @param params.callback Thumbnail callback
     */
    getThumbnails(params: FtpThumbnailsParams<Thumbnail>): Promise<void>;

    /**
     * Streams a temporary media session
     *
     * @param params.id Media session identifier
     * @param params.range Requested range
     * @param params.method HTTP method
     * @param params.stream Destination stream
     */
    streamMedia(params: FtpMediaParams<MediaStream>): Promise<void>;

    /**
     * Creates a directory
     *
     * @param params.dir Parent directory
     * @param params.name Directory name
     * @param params.authUser Authenticated user
     * @param [params.onApplying] Checkpoint before creating the directory
     */
    makeDir(params: FtpMakeDirParams): Promise<void>;

    /**
     * Moves entries between directories
     *
     * @param params.dir Source directory
     * @param params.entries Entries to move
     * @param params.destination Destination directory
     * @param params.authUser Authenticated user
     * @param params.onEntry Entry callback
     * @param [params.onComplete] Completion callback with the final operation listings when available
     * @param [params.recoveryTargets] Previously recorded destinations and whether a rename was in progress
     * @param [params.operationId] Previously recorded move identifier
     * @param [params.onPrepared] Records resolved paths and returns the move identifier before filesystem changes
     * @param [params.onStart] Callback before a rename
     * @param [params.onApplied] Callback after a confirmed rename
     * @param [params.onDeferred] Callback for a confirmed cross-volume rename failure
     * @param [params.onFailure] Failure and rollback callback
     * @returns Entries requiring a cross-volume move and their operation identifier
     */
    move(params: FtpMoveExecutionParams<SourceEntry>): Promise<FtpMovePending | undefined>;

    /**
     * Finishes a move and releases its reserved paths
     *
     * @param params.id Move identifier
     * @param params.authUser Authenticated user
     * @param params.rollback Whether to restore previously moved entries
     * @param [params.copied] Copied entries to restore when needed
     */
    finishMove(params: FtpFinishMoveParams): Promise<void>;

    /**
     * Reserves both sides of a recovered move until its phases finish
     *
     * @param params.id Move identifier
     * @param params.authUser Session owner
     * @param params.paths Paths to reserve
     * @param params.execute Work to execute while holding the reservation
     */
    withMoveReservation(params: FtpMoveReservationParams): Promise<void>;

    /**
     * Restores the paths of a persisted move
     *
     * @param params.authUser Session owner
     * @param params.paths Recorded source and destination paths
     * @param params.mode Phase that was active before rollback
     * @param [params.operationId] Existing reservation identifier
     * @param params.onRestoring Callback before restoring an item
     * @param params.onRestored Callback after restoring an item
     * @param params.onConnectionFailure Connection failure callback
     */
    restoreMove(params: FtpRestoreMoveParams): Promise<void>;

    /**
     * Copies entries between directories
     *
     * @param params.dir Source directory
     * @param params.entries Entries to copy
     * @param params.destination Destination directory
     * @param params.authUser Authenticated user
     * @param [params.operationId] Identifier of the operation holding a reservation
     * @param [params.onEntry] Entry callback
     * @param [params.onComplete] Completion callback with the final operation listings when available
     * @param [params.recoveryTargets] Exact destinations to resume in entry order
     * @param [params.onPrepared] Callback before the first destination is modified
     * @param [params.onStart] Callback before writing an entry
     * @param [params.onApplied] Callback after writing an entry
     * @param [params.onFailure] Callback with cleanup and started-item checkpoints before releasing locks
     */
    copy(params: FtpCopyParams<SourceEntry>): Promise<void>;

    /**
     * Renames an entry
     *
     * @param params.dir Directory path
     * @param params.entry Entry to rename
     * @param params.newName New entry name
     * @param params.authUser Authenticated user
     * @param [params.onApplying] Checkpoint before renaming the entry
     * @returns Renamed entry
     */
    rename(params: FtpRenameParams): Promise<FtpEntry>;

    /**
     * Creates an upload session
     *
     * @param params.dir Directory path
     * @param params.entries Upload entries
     * @param params.authUser Authenticated user
     * @param [params.onPrepared] Callback receiving resolved upload entries
     * @param [params.onExpired] Callback when the upload expires
     * @returns Upload session
     */
    createUpload(params: FtpCreateUploadParams): Promise<FtpUploadSession>;

    /**
     * Cleans up a failed or cancelled upload
     *
     * @param params.id Session identifier
     * @param params.authUser Authenticated user
     * @returns Cleanup outcome, recorded received bytes and elapsed time since upload preparation began
     */
    rollbackUpload(params: FtpTransferParams): Promise<FtpUploadRollbackResult>;

    /**
     * Uploads a session entry
     *
     * @param params.id Session identifier
     * @param params.entryPath Entry path
     * @param params.offset Chunk offset
     * @param params.file Uploaded file
     * @param params.authUser Authenticated user
     * @returns Next offset
     */
    upload(params: FtpUploadParams<UploadFile>): Promise<{ nextOffset: number }>;

    /**
     * Completes an upload session
     *
     * @param params.id Session identifier
     * @param params.authUser Authenticated user
     * @returns Completion result
     */
    completeUpload(params: FtpTransferParams): Promise<{ dir: string }>;
    /**
     * Completes an upload and returns its destination callback result
     *
     * @param params.id Session identifier
     * @param params.authUser Authenticated user
     * @param params.onComplete Completion callback with the destination directory
     * @returns Completion callback result
     */
    completeUpload<Result>(params: FtpCompleteUploadParams<Result>): Promise<Result>;

    /**
     * Cancels a transfer session
     *
     * @param params.id Session identifier
     * @param params.authUser Authenticated user
     */
    cancelTransfer(params: FtpTransferParams): Promise<void>;

    /**
     * Creates a download session
     *
     * @param params.dir Directory path
     * @param params.entries Download entries
     * @param params.authUser Authenticated user
     * @returns Download session
     */
    createDownload(params: FtpEntriesParams): Promise<FtpDownloadSession>;

    /**
     * Downloads a session entry
     *
     * @param params.id Session identifier
     * @param params.entryPath Entry path
     * @param params.offset Byte offset
     * @param params.authUser Authenticated user
     * @param params.stream Destination stream
     */
    download(params: FtpDownloadParams<DownloadStream>): Promise<void>;

    /**
     * Deletes entries from a directory
     *
     * @param params.dir Directory path
     * @param params.entries Entries to delete
     * @param params.authUser Authenticated user
     * @param [params.operationId] Identifier of the operation holding a reservation
     * @param [params.onEntry] Entry callback
     * @param [params.onStart] Callback before deleting an entry
     * @param [params.onApplied] Callback after deleting an entry
     * @param [params.onConnectionFailure] Callback when the connection closes
     * @param [params.recovery] Whether to resume an interrupted deletion
     * @param [params.recursive] Whether to delete directory contents
     * @param [params.onComplete] Completion callback with a listing on the current connection
     */
    delete(params: FtpDeleteParams<SourceEntry>): Promise<void>;
}
