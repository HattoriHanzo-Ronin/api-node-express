import FTP_QUEUE_CONTEXT from "../ftp-queue-context.js";
import FtpClient from "../../ftp-client.js";
import type SftpClient from "ssh2-sftp-client";
import ENV from "../../../../../config/environment.js";
import LOG_EVENT from "../../../../../config/log-events.js";
import Logger from "../../../../logger/logger.js";
import API_ERROR from "../../../../../config/errors.js";
import ApiError from "../../../../error/api-error.js";
import SftpErrors from "../../../../error/sftp-errors.js";
import type FtpConnectionManager from "../ftp-connection-manager.js";
import type {
    ExecuteFtpOperationParams,
    FtpLockRequest,
    FtpLockReservationParams,
    FtpLockReservationId,
    FtpHeldReservation,
    FtpLockTransferParams,
    FtpPoolType,
    Release
} from "../../../../../types/ftp/ftp-connection-manager.js";
import type {
    FtpAddConnectionParams,
    FtpCapacityPending,
    FtpConnection,
    FtpConnectionManagerDependencies,
    FtpConnectionPending,
    FtpEvictionCandidate,
    FtpPool,
    FtpPoolConfiguration,
    FtpQueueWait,
    FtpSession,
    FtpSessionWaiters,
    FtpTransferPending
} from "../../../../../types/ftp/ftp-pooled-connection-manager.js";
import type {
    FtpSessionUser,
    ExecuteRequiredFtpOperationParams
} from "../../../../../types/ftp/ftp-connection-manager.js";

const { sftpConnectionFailed, sftpConnectionOpened, sftpConnectionClosed, backgroundFailed } = LOG_EVENT;

const {
    ftpMaxConnections,
    ftpMaxTransfers,
    ftpIdleTimeout,
    ftpScaleWait,
    ftpWatcherPoolMin,
    ftpWatcherPoolMax,
    ftpInteractivePoolMin,
    ftpInteractivePoolMax,
    ftpThumbnailPoolMin,
    ftpThumbnailPoolMax,
    ftpTransferPoolMin,
    ftpTransferPoolMax,
    protectedUsers
} = ENV;
const {
    ftpConfigurationInvalid,
    ftpLockReservationFailed,
    ftpManagerClosed,
    ftpPoolScaleFailed,
    ftpConnectionCloseFailed,
    ftpPoolRestoreFailed,
    ftpQueuePersistenceFailed,
    ftpSessionClosed
} = API_ERROR;
const { getClient, closeClient: ftpCloseClient } = FtpClient;

/**
 * Manages isolated SFTP connection pools per authenticated user
 *
 * @author HattoriHanzo-Ronin
 */
export default class FtpPooledConnectionManager implements FtpConnectionManager<SftpClient> {
    private static readonly LOGGER = Logger.getLogger(FtpPooledConnectionManager);
    private static readonly POOL_CONFIG: FtpPoolConfiguration = Object.freeze({
        watcher: { min: ftpWatcherPoolMin, max: ftpWatcherPoolMax },
        interactive: { min: ftpInteractivePoolMin, max: ftpInteractivePoolMax },
        thumbnail: { min: ftpThumbnailPoolMin, max: ftpThumbnailPoolMax },
        transfer: { min: ftpTransferPoolMin, max: ftpTransferPoolMax }
    });
    private static readonly POOL_TYPES = Object.keys(FtpPooledConnectionManager.POOL_CONFIG) as FtpPoolType[];
    private static readonly MIN_CONNECTIONS_PER_USER = Object.values(FtpPooledConnectionManager.POOL_CONFIG).reduce(
        (total, { min }) => total + min,
        0
    );
    private static readonly MAX_CONNECTIONS_PER_USER = Object.values(FtpPooledConnectionManager.POOL_CONFIG).reduce(
        (total, { max }) => total + max,
        0
    );
    private static readonly PROTECTED_USER_IDS = FtpPooledConnectionManager.createProtectedUserIds();

    static {
        FtpPooledConnectionManager.validateConfiguration();
        const reservedConnections = [...FtpPooledConnectionManager.PROTECTED_USER_IDS.values()].reduce(
            (total, reserved) => total + reserved,
            0
        );
        if (
            reservedConnections > ftpMaxConnections ||
            [...FtpPooledConnectionManager.PROTECTED_USER_IDS.values()].some((reserved) => {
                return (
                    reserved < FtpPooledConnectionManager.MIN_CONNECTIONS_PER_USER ||
                    reserved > FtpPooledConnectionManager.MAX_CONNECTIONS_PER_USER
                );
            })
        ) {
            throw new ApiError({
                message: "Las reservas SFTP superan el límite global de conexiones",
                apiError: ftpConfigurationInvalid
            });
        }
    }

    private readonly dependencies: FtpConnectionManagerDependencies;
    private readonly shutdownController = new AbortController();
    private sessions = new Map<string, FtpSession>();
    private totalConnections = 0;
    private activeTransfers = 0;
    private transferQueue: FtpTransferPending[] = [];
    private capacityQueue: FtpCapacityPending[] = [];
    private allocationTail: Promise<void> = Promise.resolve();

    constructor(dependencies: FtpConnectionManagerDependencies) {
        this.dependencies = dependencies;
    }

    /**
     * Executes an FTP operation
     *
     * @param {ExecuteRequiredFtpOperationParams<SftpClient, Result>["authUser"]} params.authUser Authenticated user
     * @param [params.operationId] Identifier of the operation holding a reservation
     * @param params.pool Operation connection type
     * @param [params.paths] Exclusively locked paths
     * @param [params.sharedPaths] Shared locked paths
     * @param [params.treePaths] Exclusively locked paths and their descendants
     * @param [params.skipLocked] Disabled for this operation
     * @param [params.readOnly] Whether paths use shared locks
     * @param [params.transfer] Whether the operation reserves a transfer position
     * @param [params.onConnectionFailure] Callback when the connection closes
     * @param params.callback Operation
     * @returns Operation result
     */
    async execute<Result>(params: ExecuteRequiredFtpOperationParams<SftpClient, Result>): Promise<Result>;

    /**
     * Executes an FTP operation
     *
     * @param {ExecuteFtpOperationParams<SftpClient, Result>["authUser"]} params.authUser Authenticated user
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
    async execute<Result>(params: ExecuteFtpOperationParams<SftpClient, Result>): Promise<Result | undefined>;
    async execute<Result>({
        authUser,
        operationId,
        pool,
        paths = [],
        sharedPaths = [],
        treePaths = [],
        skipLocked = false,
        readOnly = false,
        transfer = false,
        onConnectionFailure: notifyConnectionFailure,
        callback
    }: ExecuteFtpOperationParams<SftpClient, Result>): Promise<Result | undefined> {
        const observer = pool === "watcher" ? undefined : FTP_QUEUE_CONTEXT.getStore();
        const onConnectionFailure = () => {
            observer?.onDisconnect();
            notifyConnectionFailure?.();
        };
        let session = this.sessions.get(authUser.id);
        if (pool === "watcher") {
            if (!session || !this.isSessionActive(session)) {
                return undefined;
            }
        } else {
            try {
                session = await this.getSession(authUser);
            } catch (error) {
                if (!FtpPooledConnectionManager.isQueuePersistenceFailure(error)) {
                    onConnectionFailure();
                    throw FtpPooledConnectionManager.connectionFailure(error);
                }

                throw error;
            }
        }

        if (pool !== "watcher") {
            this.touchSession(session);
        }

        let releaseTransfer: Release = () => {};
        let releasePaths: Release = () => {};
        let connection: FtpConnection | undefined;
        let connectionLost = false;
        try {
            if (transfer) {
                releaseTransfer = await this.acquireTransfer(authUser.id);
            }

            if (pool !== "watcher") {
                const request = this.unreservedPaths(session, operationId, {
                    paths: readOnly ? [] : paths,
                    sharedPaths: readOnly ? [...paths, ...sharedPaths] : sharedPaths,
                    treePaths,
                    sharedTreePaths: []
                });
                releasePaths = await this.lockPaths(session, request.paths, request.sharedPaths, request.treePaths);
            }

            try {
                connection = await this.acquire(session, pool);
            } catch (error) {
                if (
                    !FtpPooledConnectionManager.isQueuePersistenceFailure(error) &&
                    !(error instanceof ApiError && error.code === ftpPoolScaleFailed)
                ) {
                    connectionLost = true;
                    onConnectionFailure();
                }

                throw error;
            }

            if (skipLocked) {
                const releaseWatcherPaths = this.tryLockPaths(session, [], paths);
                if (!releaseWatcherPaths) {
                    return undefined;
                }

                releasePaths = releaseWatcherPaths;
            }

            const client = await connection.clientPromise;
            const { signal } = connection.disconnectController;
            signal.throwIfAborted();
            const disconnected = Promise.withResolvers<never>();
            const onDisconnect = () => {
                connectionLost = true;
                disconnected.reject(signal.reason);
                onConnectionFailure();
            };
            signal.addEventListener("abort", onDisconnect, { once: true });
            try {
                return await Promise.race([callback({ client }), disconnected.promise]);
            } finally {
                signal.removeEventListener("abort", onDisconnect);
            }
        } catch (error) {
            if (FtpPooledConnectionManager.isQueuePersistenceFailure(error)) {
                throw error;
            }

            if (
                !connection &&
                !connectionLost &&
                (session.closing ||
                    this.shutdownController.signal.aborted ||
                    (error instanceof ApiError && error.code === ftpPoolRestoreFailed))
            ) {
                connectionLost = true;
                onConnectionFailure();
            }

            if (
                connection &&
                (connection.disconnectController.signal.aborted ||
                    (error instanceof Error && "code" in error && error.code === "ERR_NOT_CONNECTED"))
            ) {
                if (!connectionLost) {
                    connectionLost = true;
                    onConnectionFailure();
                }

                if (FtpPooledConnectionManager.POOL_CONFIG[pool].min > 0) {
                    session.poolsReady = false;
                }

                const closing = this.removeConnection(session, pool, connection);
                connection = undefined;
                const affectedPool = session.pools[pool];
                if (FtpPooledConnectionManager.countReadyConnections(affectedPool) === 0) {
                    FtpPooledConnectionManager.rejectPoolQueue({
                        pool: affectedPool,
                        error: FtpPooledConnectionManager.connectionFailure(error)
                    });
                }

                void closing.catch(FtpPooledConnectionManager.logBackgroundFailure);
                void FTP_QUEUE_CONTEXT.exit(() => this.restorePool(session, pool)).catch(
                    FtpPooledConnectionManager.logBackgroundFailure
                );
            }

            throw connectionLost ? FtpPooledConnectionManager.connectionFailure(error) : error;
        } finally {
            if (connection) {
                this.release(session, pool, connection);
            }

            releasePaths();
            releaseTransfer();
            if (!connection && session.expired) {
                void this.closeSession(session).catch(FtpPooledConnectionManager.logBackgroundFailure);
            }
        }
    }

    /**
     * Returns whether a user session is active
     *
     * @param params.ownerId User identifier
     * @returns Whether the session is active
     */
    isActive({ ownerId }: { ownerId: string }) {
        const session = this.sessions.get(ownerId);
        return Boolean(session && this.isSessionActive(session));
    }

    /**
     * Registers authenticated user activity
     *
     * @param {FtpSessionUser} params.authUser Authenticated user
     */
    async touch({ authUser }: { authUser: FtpSessionUser }) {
        const session = await this.getSession(authUser);
        this.touchSession(session);
    }

    /**
     * Locks paths for the lifetime of a transfer session
     *
     * @param {FtpLockTransferParams["authUser"]} params.authUser Authenticated user
     * @param [params.operationId] Identifier of the operation holding a reservation
     * @param params.paths Exclusively locked paths
     * @param params.sharedPaths Shared locked paths
     * @param params.treePaths Exclusively locked paths and their descendants
     * @param [params.sharedTreePaths] Shared locked paths and their descendants
     * @param [params.onConnectionFailure] Connection failure callback
     * @returns Lock release function
     */
    async lockTransfer({
        authUser,
        operationId,
        paths,
        sharedPaths,
        treePaths,
        sharedTreePaths = [],
        onConnectionFailure
    }: FtpLockTransferParams) {
        const observer = FTP_QUEUE_CONTEXT.getStore();
        const session = await this.getSession(authUser).catch((error: unknown) => {
            if (!FtpPooledConnectionManager.isQueuePersistenceFailure(error)) {
                observer?.onDisconnect();
                onConnectionFailure?.();
                throw FtpPooledConnectionManager.connectionFailure(error);
            }

            throw error;
        });
        this.touchSession(session);
        session.transferLocks += 1;
        try {
            const request = this.unreservedPaths(session, operationId, {
                paths,
                sharedPaths,
                treePaths,
                sharedTreePaths
            });
            const release = await this.lockPaths(
                session,
                request.paths,
                request.sharedPaths,
                request.treePaths,
                request.sharedTreePaths
            );
            let released = false;
            return () => {
                if (released) {
                    return;
                }

                released = true;
                release();
                session.transferLocks -= 1;
                if (session.expired) {
                    void this.closeSession(session).catch(FtpPooledConnectionManager.logBackgroundFailure);
                }
            };
        } catch (error) {
            session.transferLocks -= 1;
            if (FtpPooledConnectionManager.isQueuePersistenceFailure(error)) {
                throw error;
            }

            if (session.closing || (error instanceof ApiError && error.code === ftpPoolRestoreFailed)) {
                observer?.onDisconnect();
                onConnectionFailure?.();
                throw FtpPooledConnectionManager.connectionFailure(error);
            }

            throw error;
        }
    }

    /**
     * Reserves paths for an operation and its steps
     *
     * @param params.operationId Operation identifier
     * @param {FtpLockReservationParams["authUser"]} params.authUser Authenticated user
     * @param params.paths Exclusively reserved paths
     * @param params.treePaths Exclusively reserved paths and descendants
     */
    async reserveTransfer({ authUser, operationId, paths, treePaths }: FtpLockReservationParams) {
        const session = await this.getSession(authUser);
        ApiError.handle([
            {
                condition: session.pendingReservations.has(operationId),
                message: "La operación ya tiene una reserva pendiente",
                apiError: ftpLockReservationFailed
            }
        ]);
        session.pendingReservations.add(operationId);
        try {
            const release = await this.lockTransfer({ authUser, operationId, paths, treePaths, sharedPaths: [] });
            const reservation = session.reservations.get(operationId) ?? {
                paths: [],
                sharedPaths: [],
                treePaths: [],
                releases: []
            };
            reservation.paths.push(...paths);
            reservation.treePaths.push(...treePaths);
            reservation.releases.push(release);
            session.reservations.set(operationId, reservation);
        } finally {
            session.pendingReservations.delete(operationId);
        }
    }

    /**
     * Associates acquired locks with an operation
     *
     * @param {FtpHeldReservation["authUser"]} params.authUser Authenticated user
     * @param params.operationId Operation identifier
     * @param params.paths Locked paths
     * @param [params.sharedPaths] Paths held with shared locks
     * @param params.treePaths Locked paths and descendants
     * @param params.release Lock release function
     */
    holdTransfer({ authUser, operationId, paths, treePaths, release, sharedPaths = [] }: FtpHeldReservation) {
        const session = this.sessions.get(authUser.id);
        ApiError.handle([
            {
                condition: !session || session.closing,
                message: "La sesión SFTP se ha cerrado",
                apiError: ftpSessionClosed
            }
        ]);
        const reservations = session!.reservations;
        const reservation = reservations.get(operationId) ?? {
            paths: [],
            sharedPaths: [],
            treePaths: [],
            releases: []
        };
        reservation.paths.push(...paths);
        reservation.sharedPaths.push(...sharedPaths);
        reservation.treePaths.push(...treePaths);
        reservation.releases.push(release);
        reservations.set(operationId, reservation);
    }

    /**
     * Releases an operation's reserved paths
     *
     * @param {FtpLockReservationId["authUser"]} params.authUser Authenticated user
     * @param params.operationId Operation identifier
     */
    releaseReservation({ authUser, operationId }: FtpLockReservationId) {
        const session = this.sessions.get(authUser.id);
        ApiError.handle([
            {
                condition: Boolean(session?.pendingReservations.has(operationId)),
                message: "La operación tiene una reserva pendiente",
                apiError: ftpLockReservationFailed
            }
        ]);
        const reservation = session?.reservations.get(operationId);
        if (!session || !reservation) {
            return;
        }

        session.reservations.delete(operationId);
        reservation.releases.forEach((release) => release());
    }

    /**
     * Closes every managed FTP connection
     */
    async closeAll() {
        this.shutdownController.abort(
            new ApiError({ message: "El gestor SFTP se ha cerrado", apiError: ftpManagerClosed })
        );
        for (const pending of this.transferQueue.splice(0)) {
            pending.reject(new ApiError({ message: "El gestor SFTP se ha cerrado", apiError: ftpManagerClosed }));
        }
        for (const pending of this.capacityQueue.splice(0)) {
            pending.reject(new ApiError({ message: "El gestor SFTP se ha cerrado", apiError: ftpManagerClosed }));
        }
        await Promise.all([...this.sessions.values()].map((session) => this.closeSession(session, true)));
    }

    private acquireTransfer(ownerId: string): Promise<Release> {
        this.shutdownController.signal.throwIfAborted();
        if (this.activeTransfers < ftpMaxTransfers) {
            this.activeTransfers += 1;
            return Promise.resolve(() => this.releaseTransfer());
        }

        if (this.transferQueue.length === 0) {
            FtpPooledConnectionManager.LOGGER.info({
                event: LOG_EVENT.sftpTransferLimitReached,
                message: "SFTP transfer capacity has waiting operations",
                context: `User: ${ownerId}\nGlobal limit: ${ftpMaxTransfers}`
            });
        }

        const { promise: waiting, resolve, reject } = Promise.withResolvers<Release>();
        const pending = { ownerId, resolve, reject };
        this.transferQueue.push(pending);
        return this.waitForQueue({
            waiting,
            release: (release) => release(),
            cancel: () => FtpPooledConnectionManager.removeWaiter(this.transferQueue, pending)
        });
    }

    private releaseTransfer(): void {
        const pending = this.transferQueue.shift();
        if (pending) {
            pending.resolve(() => this.releaseTransfer());
            return;
        }

        this.activeTransfers -= 1;
    }

    private async getSession(authUser: FtpSessionUser): Promise<FtpSession> {
        ApiError.handle([
            {
                condition: this.shutdownController.signal.aborted,
                message: "El gestor SFTP se ha cerrado",
                apiError: ftpManagerClosed
            }
        ]);
        const previous = this.sessions.get(authUser.id);
        if (previous) {
            const canReuse =
                !previous.initialized ||
                FtpPooledConnectionManager.hasReadyPools(previous) ||
                !this.isSessionIdle(previous);
            if (canReuse) {
                return previous;
            }

            void this.closeSession(previous, true).catch(FtpPooledConnectionManager.logBackgroundFailure);
        }

        const session: FtpSession = {
            ownerId: authUser.id,
            lastActivity: Date.now(),
            pools: {
                watcher: { connections: [], queue: [] },
                interactive: { connections: [], queue: [] },
                thumbnail: { connections: [], queue: [] },
                transfer: { connections: [], queue: [] }
            },
            lockedPaths: new Map<string, { exclusive: boolean; shared: number }>(),
            lockedTrees: new Set<string>(),
            sharedTrees: new Map<string, number>(),
            reservations: new Map(),
            pendingReservations: new Set(),
            transferLocks: 0,
            lockQueue: [],
            closing: false,
            initializing: Promise.resolve()
        };
        this.sessions.set(authUser.id, session);
        session.initializing = Promise.allSettled(
            FtpPooledConnectionManager.POOL_TYPES.flatMap((pool) => {
                return Array.from({ length: FtpPooledConnectionManager.POOL_CONFIG[pool].min }, () => {
                    return this.addConnection({ session, type: pool, waitForMonitor: false });
                });
            })
        )
            .then((results) => {
                const rejected = results.find((result) => result.status === "rejected");
                if (rejected) {
                    throw rejected.reason;
                }

                for (const result of results) {
                    if (result.status === "fulfilled" && result.value) {
                        result.value.busy = false;
                    }
                }
            })
            .catch(async (error) => {
                await this.closeSession(session, true);
                throw error;
            });
        await session.initializing;
        this.touchSession(session);
        session.initialized = true;
        this.notifyPoolsReady(session);
        return session;
    }

    private async acquire(session: FtpSession, type: FtpPoolType): Promise<FtpConnection> {
        await session.initializing;
        this.shutdownController.signal.throwIfAborted();
        ApiError.handle([
            {
                condition: session.closing,
                message: "La sesión SFTP se ha cerrado",
                apiError: ftpSessionClosed
            }
        ]);

        const pool = session.pools[type];
        const connection =
            pool.connections.find(({ busy, disconnectController }) => !busy && !disconnectController.signal.aborted) ??
            pool.connections.find(({ busy }) => !busy);
        if (connection) {
            connection.busy = true;
            return connection;
        }

        const { min, max } = FtpPooledConnectionManager.POOL_CONFIG[type];
        const minimum = Math.max(1, min);
        if (pool.connections.length < minimum) {
            const newConnection = await this.addConnection({
                session,
                type,
                isNeeded: () => pool.connections.length < minimum,
                waitForMonitor: false
            });
            if (newConnection) {
                newConnection.busy = true;
                return newConnection;
            }

            return this.acquire(session, type);
        }

        const { promise: waiting, resolve, reject } = Promise.withResolvers<FtpConnection>();
        const pending: FtpConnectionPending = { resolve, reject };
        const wasEmpty = pool.queue.length === 0;
        pool.queue.push(pending);
        if (type !== "watcher" && wasEmpty && pool.connections.length >= max) {
            FtpPooledConnectionManager.logSaturatedPool(session, type);
        }

        if (pool.connections.length < max) {
            pending.scaleTimeout = setTimeout(() => {
                void FTP_QUEUE_CONTEXT.exit(() => this.scale(session, type));
            }, ftpScaleWait);
            pending.scaleTimeout.unref();
        }

        if (type === "watcher") {
            return waiting;
        }

        return this.waitForQueue({
            waiting,
            release: (connection) => this.release(session, type, connection),
            cancel: () => {
                clearTimeout(pending.scaleTimeout);
                return FtpPooledConnectionManager.removeWaiter(pool.queue, pending);
            }
        });
    }

    private async scale(session: FtpSession, type: FtpPoolType): Promise<void> {
        const pool = session.pools[type];
        const { max } = FtpPooledConnectionManager.POOL_CONFIG[type];
        if (!pool.queue.length || pool.connections.length >= max) {
            return;
        }

        try {
            const connection = await this.addConnection({
                session,
                type,
                isNeeded: () => pool.queue.length > 0 && pool.connections.length < max
            });
            if (connection && !this.dispatch(pool, connection)) {
                connection.busy = false;
            }

            if (connection && pool.queue.length && pool.connections.length >= max) {
                FtpPooledConnectionManager.logSaturatedPool(session, type);
            }
        } catch (error) {
            if (!(error instanceof ApiError)) {
                FtpPooledConnectionManager.LOGGER.error({
                    event: sftpConnectionFailed,
                    message: "SFTP pool expansion failed",
                    context: `User: ${session.ownerId}\nPool: ${type}`,
                    error
                });
            }

            const waiting = pool.queue.shift();
            if (!waiting) {
                return;
            }

            clearTimeout(waiting.scaleTimeout);
            waiting.reject(
                new ApiError({
                    message: "No se ha podido ampliar el pool SFTP",
                    apiError: ftpPoolScaleFailed,
                    cause: error
                })
            );
        }
    }

    private release(session: FtpSession, type: FtpPoolType, connection: FtpConnection): void {
        connection.busy = false;
        connection.lastUsed = Date.now();
        const pool = session.pools[type];
        this.capacityQueue.shift()?.resolve();
        if (!this.dispatch(pool, connection) && session.expired) {
            void this.closeSession(session).catch(FtpPooledConnectionManager.logBackgroundFailure);
        }
    }

    private dispatch(pool: FtpPool, connection: FtpConnection): boolean {
        const pending = pool.queue.shift();
        if (!pending) {
            return false;
        }

        clearTimeout(pending.scaleTimeout);
        connection.busy = true;
        pending.resolve(connection);
        return true;
    }

    private static hasReadyPools({ pools }: FtpSession): boolean {
        return FtpPooledConnectionManager.POOL_TYPES.every((type) => {
            return (
                FtpPooledConnectionManager.countReadyConnections(pools[type]) >=
                FtpPooledConnectionManager.POOL_CONFIG[type].min
            );
        });
    }

    private static countReadyConnections({ connections }: FtpPool): number {
        return connections.filter(({ ready, disconnectController }) => ready && !disconnectController.signal.aborted)
            .length;
    }

    private static rejectPoolQueue({ pool, error }: { pool: FtpPool; error: ApiError }): void {
        for (const pending of pool.queue.splice(0)) {
            clearTimeout(pending.scaleTimeout);
            pending.reject(error);
        }
    }

    private async addConnection({
        session,
        type,
        isNeeded = () => true,
        waitForMonitor = true
    }: FtpAddConnectionParams): Promise<FtpConnection | null> {
        await this.dependencies.sftpMonitorService.waitUntilReady({
            signal: this.shutdownController.signal,
            wait: waitForMonitor
        });
        ApiError.handle([
            {
                condition: session.closing || Boolean(session.expired),
                message: "La sesión SFTP se ha cerrado",
                apiError: ftpSessionClosed
            }
        ]);
        if (!isNeeded()) {
            return null;
        }

        let releaseAllocation: Release = () => {};
        const previousAllocation = this.allocationTail;
        this.allocationTail = new Promise((resolve) => {
            releaseAllocation = resolve;
        });
        await previousAllocation;
        let connection: FtpConnection | undefined;
        try {
            if (!(await this.ensureCapacity(session, isNeeded)) || !isNeeded()) {
                return null;
            }

            connection = {
                type,
                busy: true,
                lastUsed: Date.now(),
                disconnectController: new AbortController(),
                clientPromise: Promise.resolve().then(() => {
                    return (this.dependencies.createClient ?? getClient)({ ownerId: session.ownerId });
                })
            };
            session.pools[type].connections.push(connection);
            this.totalConnections += 1;
        } finally {
            releaseAllocation();
        }
        if (!connection) {
            return null;
        }

        try {
            const client = await connection.clientPromise;
            const { disconnectController } = connection;
            const onDisconnect = (cause?: unknown) => {
                if (disconnectController.signal.aborted) {
                    return;
                }

                const { min } = FtpPooledConnectionManager.POOL_CONFIG[type];
                if (min > 0) {
                    session.poolsReady = false;
                }

                const error = FtpPooledConnectionManager.connectionFailure(cause);
                disconnectController.abort(error);
                if (min === 0 && !connection.busy) {
                    void this.removeConnection(session, type, connection).catch(
                        FtpPooledConnectionManager.logBackgroundFailure
                    );
                }

                if (
                    !session.closing &&
                    FtpPooledConnectionManager.POOL_TYPES.every(
                        (pool) => FtpPooledConnectionManager.countReadyConnections(session.pools[pool]) === 0
                    )
                ) {
                    this.rejectSessionWaiters({ session, error });
                }
            };
            connection.onDisconnect = onDisconnect;
            client.on("close", onDisconnect);
            client.on("end", onDisconnect);
            client.on("error", onDisconnect);
            connection.ready = true;
            FtpPooledConnectionManager.LOGGER.info({
                event: sftpConnectionOpened,
                message: "SFTP connection opened",
                context: `User: ${session.ownerId}\nPool: ${type}`
            });
            this.notifyPoolsReady(session);
            return connection;
        } catch (error) {
            await this.removeConnection(session, type, connection);
            throw error;
        }
    }

    private async ensureCapacity(requestSession: FtpSession, isNeeded: () => boolean): Promise<boolean> {
        while (!this.hasCapacity(requestSession)) {
            if (!isNeeded()) {
                return false;
            }

            const candidate = this.getEvictionCandidate(requestSession.ownerId);
            if (!candidate) {
                if (this.capacityQueue.length === 0) {
                    FtpPooledConnectionManager.LOGGER.info({
                        event: LOG_EVENT.sftpCapacitySaturated,
                        message: "SFTP connection capacity has waiting operations",
                        context: `User: ${requestSession.ownerId}\nGlobal limit: ${ftpMaxConnections}`
                    });
                }

                const { promise: waiting, resolve, reject } = Promise.withResolvers<void>();
                const pending = { ownerId: requestSession.ownerId, resolve, reject };
                this.capacityQueue.push(pending);
                await this.waitForQueue({
                    waiting,
                    release: () => {},
                    cancel: () => FtpPooledConnectionManager.removeWaiter(this.capacityQueue, pending)
                });
                continue;
            }

            if ("connection" in candidate) {
                await this.removeConnection(candidate.session, candidate.type, candidate.connection);
            } else {
                await this.closeSession(candidate.session, true);
            }
        }
        return isNeeded();
    }

    private hasCapacity(requestSession: FtpSession): boolean {
        const projectedCounts = new Map<string, number>();
        for (const session of this.sessions.values()) {
            projectedCounts.set(session.ownerId, this.countConnections(session));
        }
        projectedCounts.set(requestSession.ownerId, (projectedCounts.get(requestSession.ownerId) ?? 0) + 1);
        const unclaimedReservations = [...FtpPooledConnectionManager.PROTECTED_USER_IDS].reduce(
            (total, [ownerId, reserved]) => total + Math.max(0, reserved - (projectedCounts.get(ownerId) ?? 0)),
            0
        );
        return this.totalConnections + 1 + unclaimedReservations <= ftpMaxConnections;
    }

    private getEvictionCandidate(excludedOwnerId: string): FtpEvictionCandidate | undefined {
        const sessions = [...this.sessions.values()];
        for (const session of sessions.sort((a, b) => a.lastActivity - b.lastActivity)) {
            for (const type of FtpPooledConnectionManager.POOL_TYPES) {
                const pool = session.pools[type];
                const minimum = FtpPooledConnectionManager.POOL_CONFIG[type].min;
                const connection = pool.connections.find((item, index) => index >= minimum && !item.busy);
                if (connection) {
                    return { session, type, connection };
                }
            }
        }
        return sessions
            .filter((session) => session.ownerId !== excludedOwnerId)
            .filter((session) => {
                return (
                    !FtpPooledConnectionManager.PROTECTED_USER_IDS.has(session.ownerId) && this.isSessionIdle(session)
                );
            })
            .map((session) => ({ session }))
            .at(0);
    }

    private async removeConnection(session: FtpSession, type: FtpPoolType, connection: FtpConnection): Promise<void> {
        const pool = session.pools[type];
        const index = pool.connections.indexOf(connection);
        if (index === -1) {
            return;
        }

        pool.connections.splice(index, 1);
        this.totalConnections -= 1;
        this.capacityQueue.shift()?.resolve();
        const result = await Promise.allSettled([connection.clientPromise]);
        if (result[0].status === "rejected") {
            return;
        }

        const { value: client } = result[0];
        try {
            await (this.dependencies.closeClient ?? ftpCloseClient)({ client });
            FtpPooledConnectionManager.LOGGER.info({
                event: sftpConnectionClosed,
                message: "SFTP connection closed",
                context: `User: ${session.ownerId}\nPool: ${type}`
            });
        } catch (error) {
            if (!(error instanceof ApiError)) {
                FtpPooledConnectionManager.LOGGER.error({
                    event: sftpConnectionFailed,
                    message: "SFTP connection close failed",
                    context: `User: ${session.ownerId}\nPool: ${type}`,
                    error
                });
            }

            throw new ApiError({
                message: "No se ha podido cerrar la conexión SFTP",
                apiError: ftpConnectionCloseFailed,
                cause: error
            });
        } finally {
            const { onDisconnect } = connection;
            if (onDisconnect) {
                client.removeListener("close", onDisconnect);
                client.removeListener("end", onDisconnect);
                client.removeListener("error", onDisconnect);
            }
        }
    }

    private async restorePool(session: FtpSession, type: FtpPoolType): Promise<void> {
        if (session.closing || session.expired) {
            return;
        }

        const pool = session.pools[type];
        if (pool.connections.length >= FtpPooledConnectionManager.POOL_CONFIG[type].min && !pool.queue.length) {
            this.notifyPoolsReady(session);
            return;
        }

        try {
            const connection = await this.addConnection({
                session,
                type,
                isNeeded: () => {
                    return (
                        !session.closing &&
                        !session.expired &&
                        pool.connections.length < FtpPooledConnectionManager.POOL_CONFIG[type].max &&
                        (pool.connections.length < FtpPooledConnectionManager.POOL_CONFIG[type].min ||
                            pool.queue.length > 0)
                    );
                }
            });
            if (connection && !this.dispatch(pool, connection)) {
                connection.busy = false;
            }
        } catch (error) {
            if (!(error instanceof ApiError)) {
                FtpPooledConnectionManager.LOGGER.error({
                    event: sftpConnectionFailed,
                    message: "SFTP pool restoration failed",
                    context: `User: ${session.ownerId}\nPool: ${type}`,
                    error
                });
            }

            const failure = SftpErrors.disconnected({ cause: error });
            if (FtpPooledConnectionManager.countReadyConnections(pool) === 0) {
                FtpPooledConnectionManager.rejectPoolQueue({ pool, error: failure });
            }

            throw failure;
        }
    }

    private notifyPoolsReady(session: FtpSession): void {
        const { onPoolsReady } = this.dependencies;
        if (!onPoolsReady || !session.initialized || session.poolsReady || session.closing || session.expired) {
            return;
        }

        if (!FtpPooledConnectionManager.hasReadyPools(session)) {
            return;
        }

        session.poolsReady = true;
        void Promise.resolve()
            .then(() => FTP_QUEUE_CONTEXT.exit(() => onPoolsReady({ ownerId: session.ownerId })))
            .catch(FtpPooledConnectionManager.logBackgroundFailure);
    }

    private touchSession(session: FtpSession): void {
        session.lastActivity = Date.now();
        session.expired = false;
        clearTimeout(session.idleTimeout);
        session.idleTimeout = setTimeout(
            () => void this.expire(session).catch(FtpPooledConnectionManager.logBackgroundFailure),
            ftpIdleTimeout
        );
        session.idleTimeout.unref();
    }

    private async expire(session: FtpSession): Promise<void> {
        session.expired = true;
        if (!this.isSessionIdle(session)) {
            return;
        }

        if (FtpPooledConnectionManager.PROTECTED_USER_IDS.has(session.ownerId)) {
            await this.trimProtectedSession(session);
            return;
        }

        await this.closeSession(session, true);
    }

    private async trimProtectedSession(session: FtpSession): Promise<void> {
        for (const type of FtpPooledConnectionManager.POOL_TYPES) {
            const pool = session.pools[type];
            while (pool.connections.length > FtpPooledConnectionManager.POOL_CONFIG[type].min) {
                const connection = pool.connections.at(-1);
                if (!connection) {
                    return;
                }

                await this.removeConnection(session, type, connection);
            }
        }
    }

    private async closeSession(session: FtpSession, force = false): Promise<void> {
        if (session.closing || (!force && !this.isSessionIdle(session))) {
            return;
        }

        session.closing = true;
        clearTimeout(session.idleTimeout);
        this.sessions.delete(session.ownerId);
        const error = new ApiError({ message: "La sesión SFTP se ha cerrado", apiError: ftpSessionClosed });
        this.rejectSessionWaiters({ session, error });
        await Promise.all(
            FtpPooledConnectionManager.POOL_TYPES.flatMap((type) => {
                return [...session.pools[type].connections].map((connection) => {
                    return this.removeConnection(session, type, connection);
                });
            })
        );
    }

    private rejectSessionWaiters({ session, error }: FtpSessionWaiters): void {
        for (const type of FtpPooledConnectionManager.POOL_TYPES) {
            FtpPooledConnectionManager.rejectPoolQueue({ pool: session.pools[type], error });
        }

        for (const queue of [this.transferQueue, this.capacityQueue]) {
            for (let index = queue.length - 1; index >= 0; index -= 1) {
                if (queue[index].ownerId === session.ownerId) {
                    const [pending] = queue.splice(index, 1);
                    pending.reject(error);
                }
            }
        }

        for (const pending of session.lockQueue.splice(0)) {
            pending.reject(error);
        }
    }

    private async lockPaths(
        session: FtpSession,
        paths: string[],
        sharedPaths: string[],
        treePaths: string[],
        sharedTreePaths: string[] = []
    ): Promise<Release> {
        ApiError.handle([
            {
                condition: this.shutdownController.signal.aborted,
                message: "El gestor SFTP se ha cerrado",
                apiError: ftpManagerClosed
            },
            {
                condition: session.closing,
                message: "La sesión SFTP se ha cerrado",
                apiError: ftpSessionClosed
            }
        ]);
        const request = this.normalizeLockRequest(paths, sharedPaths, treePaths, sharedTreePaths);
        const queuedRequest = {
            ...request,
            sharedPaths: request.sharedPaths.filter((path) => !session.lockedPaths.get(path)?.shared)
        };
        const release =
            !session.lockQueue.some(
                (pending) => !pending.treePaths.length && this.lockRequestsConflict(queuedRequest, pending)
            ) &&
            this.tryLockPaths(session, request.paths, request.sharedPaths, request.treePaths, request.sharedTreePaths);
        if (release) {
            return release;
        }

        const { promise: waiting, resolve, reject } = Promise.withResolvers<Release>();
        const pending = { ...request, resolve, reject };
        session.lockQueue.push(pending);
        return this.waitForQueue({
            waiting,
            release: (release) => release(),
            cancel: () => {
                const removed = FtpPooledConnectionManager.removeWaiter(session.lockQueue, pending);
                if (removed) {
                    this.dispatchLocks(session);
                }

                return removed;
            }
        });
    }

    private async waitForQueue<Resource>({ waiting, release, cancel }: FtpQueueWait<Resource>): Promise<Resource> {
        const checkpoint = FTP_QUEUE_CONTEXT.getStore()?.onWait();
        if (!checkpoint) {
            return waiting;
        }

        try {
            const [resource] = await Promise.all([waiting, checkpoint]);
            return resource;
        } catch (error) {
            if (!cancel()) {
                void waiting.then(release, () => {});
            }

            throw error;
        }
    }

    private static connectionFailure(cause: unknown): ApiError {
        if (cause instanceof ApiError) {
            const { code } = cause;
            if (code === ftpManagerClosed || code === ftpSessionClosed || code === ftpPoolScaleFailed) {
                return cause;
            }
        }

        return SftpErrors.disconnected({ cause });
    }

    private static isQueuePersistenceFailure(error: unknown): boolean {
        return error instanceof ApiError && error.code === ftpQueuePersistenceFailed;
    }

    private static removeWaiter<Waiter>(queue: Waiter[], pending: Waiter): boolean {
        const index = queue.indexOf(pending);
        if (index < 0) {
            return false;
        }

        queue.splice(index, 1);
        return true;
    }

    private tryLockPaths(
        session: FtpSession,
        paths: string[],
        sharedPaths: string[] = [],
        treePaths: string[] = [],
        sharedTreePaths: string[] = []
    ): Release | null {
        const active: FtpLockRequest = {
            paths: [],
            sharedPaths: [],
            treePaths: [...session.lockedTrees],
            sharedTreePaths: [...session.sharedTrees.keys()]
        };
        for (const [path, { exclusive, shared }] of session.lockedPaths) {
            if (exclusive) {
                active.paths.push(path);
            }

            if (shared > 0) {
                active.sharedPaths.push(path);
            }
        }
        if (this.lockRequestsConflict({ paths, sharedPaths, treePaths, sharedTreePaths }, active)) {
            return null;
        }

        paths.forEach((path) => session.lockedPaths.set(path, { exclusive: true, shared: 0 }));
        sharedPaths.forEach((path) => {
            const lock = session.lockedPaths.get(path) ?? { exclusive: false, shared: 0 };
            lock.shared += 1;
            session.lockedPaths.set(path, lock);
        });
        treePaths.forEach((path) => session.lockedTrees.add(path));
        sharedTreePaths.forEach((path) => session.sharedTrees.set(path, (session.sharedTrees.get(path) ?? 0) + 1));
        return () => {
            paths.forEach((path) => session.lockedPaths.delete(path));
            sharedPaths.forEach((path) => {
                const lock = session.lockedPaths.get(path);
                if (!lock) {
                    return;
                }

                lock.shared -= 1;
                if (!lock.shared) {
                    session.lockedPaths.delete(path);
                }
            });
            treePaths.forEach((path) => session.lockedTrees.delete(path));
            sharedTreePaths.forEach((path) => {
                const remaining = (session.sharedTrees.get(path) ?? 0) - 1;
                if (remaining === 0) {
                    session.sharedTrees.delete(path);
                    return;
                }

                session.sharedTrees.set(path, remaining);
            });
            this.dispatchLocks(session);
        };
    }

    private dispatchLocks(session: FtpSession): void {
        for (let index = 0; index < session.lockQueue.length;) {
            const pending = session.lockQueue[index];
            if (
                session.lockQueue
                    .slice(0, index)
                    .some((earlier) => !earlier.treePaths.length && this.lockRequestsConflict(earlier, pending))
            ) {
                index += 1;
                continue;
            }

            const release = this.tryLockPaths(
                session,
                pending.paths,
                pending.sharedPaths,
                pending.treePaths,
                pending.sharedTreePaths
            );
            if (!release) {
                index += 1;
                continue;
            }

            session.lockQueue.splice(index, 1);
            pending.resolve(release);
        }
    }

    private static logSaturatedPool(session: FtpSession, type: FtpPoolType): void {
        FtpPooledConnectionManager.LOGGER.info({
            event: LOG_EVENT.sftpPoolSaturated,
            message: "SFTP pool has waiting operations at its connection limit",
            context: `User: ${session.ownerId}\nPool: ${type}\nLimit: ${FtpPooledConnectionManager.POOL_CONFIG[type].max}\nWaiting operations: ${session.pools[type].queue.length}`
        });
    }

    private static logBackgroundFailure(error: unknown): void {
        if (error instanceof ApiError) {
            return;
        }

        FtpPooledConnectionManager.LOGGER.error({
            event: backgroundFailed,
            message: "SFTP background task failed",
            error
        });
    }

    private static validateConfiguration(): void {
        const { watcher, interactive, thumbnail, transfer } = FtpPooledConnectionManager.POOL_CONFIG;
        const validPools = Object.values(FtpPooledConnectionManager.POOL_CONFIG).every(({ min, max }) => min <= max);
        if (
            !validPools ||
            watcher.max > 1 ||
            interactive.max > 1 ||
            thumbnail.min !== 0 ||
            thumbnail.max !== 1 ||
            transfer.max > 4 ||
            FtpPooledConnectionManager.MIN_CONNECTIONS_PER_USER > ftpMaxConnections
        ) {
            throw new ApiError({
                message: "La configuración de los pools SFTP no es válida",
                apiError: ftpConfigurationInvalid
            });
        }
    }

    private static createProtectedUserIds(): Map<string, number> {
        return new Map(
            Object.entries(protectedUsers).flatMap(([ownerId, { ftp }]) => (ftp === undefined ? [] : [[ownerId, ftp]]))
        );
    }

    private countConnections(session: FtpSession): number {
        return FtpPooledConnectionManager.POOL_TYPES.reduce(
            (total, type) => total + session.pools[type].connections.length,
            0
        );
    }

    private isSessionIdle(session: FtpSession): boolean {
        return (
            session.transferLocks === 0 &&
            session.lockQueue.length === 0 &&
            FtpPooledConnectionManager.POOL_TYPES.every((type) => {
                const pool = session.pools[type];
                return pool.queue.length === 0 && pool.connections.every((connection) => !connection.busy);
            })
        );
    }

    private unreservedPaths(
        session: FtpSession,
        operationId: string | undefined,
        request: FtpLockRequest
    ): FtpLockRequest {
        const reservation = operationId ? session.reservations.get(operationId) : undefined;
        if (!reservation) {
            return request;
        }

        const covered = (path: string) => {
            return (
                reservation.paths.includes(path) || reservation.treePaths.some((tree) => this.isWithinPath(path, tree))
            );
        };
        const coveredTree = (path: string) => {
            return reservation.treePaths.some((tree) => this.isWithinPath(path, tree));
        };
        return {
            paths: request.paths.filter((path) => !covered(path)),
            sharedPaths: request.sharedPaths.filter(
                (path) => !covered(path) && !reservation.sharedPaths.includes(path)
            ),
            treePaths: request.treePaths.filter((path) => !coveredTree(path)),
            sharedTreePaths: request.sharedTreePaths.filter((path) => !coveredTree(path))
        };
    }

    private normalizeLockRequest(
        paths: string[],
        sharedPaths: string[],
        treePaths: string[] = [],
        sharedTreePaths: string[] = []
    ): FtpLockRequest {
        const normalizedPaths = [...new Set(paths)].sort();
        const exclusivePaths = new Set(normalizedPaths);
        return {
            paths: normalizedPaths,
            sharedPaths: [...new Set(sharedPaths)].filter((path) => !exclusivePaths.has(path)).sort(),
            treePaths: [...new Set(treePaths)].sort(),
            sharedTreePaths: [...new Set(sharedTreePaths)].sort()
        };
    }

    private lockRequestsConflict(first: FtpLockRequest, second: FtpLockRequest): boolean {
        const secondExclusive = new Set(second.paths);
        const secondShared = new Set(second.sharedPaths);
        return (
            first.sharedTreePaths.some((tree) => {
                return [...second.paths, ...second.treePaths].some(
                    (path) => this.isWithinPath(path, tree) || this.isWithinPath(tree, path)
                );
            }) ||
            second.sharedTreePaths.some((tree) => {
                return [...first.paths, ...first.treePaths].some(
                    (path) => this.isWithinPath(path, tree) || this.isWithinPath(tree, path)
                );
            }) ||
            first.paths.some((path) => secondExclusive.has(path) || secondShared.has(path)) ||
            first.sharedPaths.some((path) => secondExclusive.has(path)) ||
            first.treePaths.some((tree) => {
                return [...second.paths, ...second.sharedPaths, ...second.treePaths].some((path) => {
                    return this.isWithinPath(path, tree);
                });
            }) ||
            second.treePaths.some((tree) => {
                return [...first.paths, ...first.sharedPaths, ...first.treePaths].some((path) => {
                    return this.isWithinPath(path, tree);
                });
            }) ||
            first.treePaths.some((tree) => second.paths.some((path) => this.isWithinPath(tree, path))) ||
            second.treePaths.some((tree) => first.paths.some((path) => this.isWithinPath(tree, path)))
        );
    }

    private isWithinPath(path: string, tree: string): boolean {
        return path === tree || path.startsWith(`${tree}/`) || tree === ".";
    }

    private isSessionActive(session: FtpSession): boolean {
        return !session.expired && Date.now() - session.lastActivity < ftpIdleTimeout;
    }
}
