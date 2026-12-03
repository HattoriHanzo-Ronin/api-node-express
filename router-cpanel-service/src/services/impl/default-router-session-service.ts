import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { addAbortListener, once } from "node:events";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { HTTPRequest } from "puppeteer-core";
import { setTimeout as delay } from "node:timers/promises";
import puppeteer from "puppeteer-core";
import ENV from "../../config/environment.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import type RouterSessionService from "../router-session-service.js";
import type {
    CloseRouterSessionParams,
    CreateRouterSessionParams,
    MarkRouterSessionInteractionParams,
    NavigateRouterSessionParams,
    OpenRouterSessionVncSocketParams,
    RefreshRouterSessionParams,
    RouterSessionResponse,
    SubscribeRouterSessionStatusParams
} from "../../types/router-session/router-session-service.js";
import type {
    AutofillRouterPasswordParams,
    CaptureInitialUrlParams,
    CleanupRouterSessionParams,
    ConnectRouterSocketParams,
    CreateRouterSessionInternalParams,
    RouterSessionServiceDependencies,
    FillRouterPasswordParams,
    GetRouterSessionParams,
    GetViewerUrlParams,
    MarkRouterSessionLoadingParams,
    RouterSession,
    ScheduleRouterSessionCloseParams,
    SetRouterSessionLoadingParams,
    StartProcessParams,
    WatchRouterPageLoadingParams,
    RouterSessionDraft,
    RouterSessionProcessParams,
    CloseRouterSessionInternalParams,
    ReleaseRouterSessionParams,
    RouterSessionFailureParams,
    RouterPasswordInput,
    RouterFrameCheckParams,
    RouterFrameCheckResult
} from "../../types/router-session/default-router-session-service.js";
import ApiError from "../../utils/error/api-error.js";
import Logger from "../../utils/logger/logger.js";

const {
    sessionClosed,
    sessionNavigated,
    sessionCleanupFailed,
    sessionAutofillFailed,
    sessionCreated,
    sessionOperationFailed,
    vncConnectionFailed,
    authorizationDenied,
    vncCapacityReached,
    sessionCapacityReached,
    sessionProcessFailed
} = LOG_EVENT;

const {
    chromePath,
    displayBase,
    maxActiveUsers,
    maxSessionsPerUser,
    maxVncConnectionsPerSession,
    publicUrl,
    sessionInactivityTimeout,
    vncPortBase
} = ENV;
const {
    routerSessionCapacityReached,
    routerSessionConnectionCapacityReached,
    routerSessionFailed,
    routerSessionInvalid,
    routerSessionNotFound
} = API_ERROR;

/**
 * Manages isolated visible browser sessions for router control panels
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultRouterSessionService implements RouterSessionService<Socket> {
    private static readonly LOGGER = Logger.getLogger(DefaultRouterSessionService);
    private static readonly PASSWORD_SELECTOR =
        'input[type="password"], input[name="password"], input[name="Password"]';
    private static readonly SUBMIT_SELECTOR =
        'button[type="submit"], input[type="submit"], button:not([type]), .login_button, button.login-btn, button[data-cy="loginBtn"], input#loginSub, input.subBtn';
    private static readonly NAVIGATION_TIMEOUT = 30_000;
    private static readonly PROCESS_CLOSE_TIMEOUT = 5_000;
    private static readonly AUTO_LOGIN_ERRORS = 4;
    private static readonly AUTO_LOGIN_INTERVAL = 250;
    private static readonly AUTO_LOGIN_TIMEOUT = 10_000;
    private static readonly LOADING_CLEAR_DELAY = 200;
    private static readonly LOADING_INTERACTION_TIMEOUT = 1_500;
    private static readonly LOADING_RESOURCE_TYPES: readonly string[] = ["document", "fetch", "xhr"];
    private static readonly VNC_CONNECTION_ATTEMPTS = 50;
    private static readonly VNC_CONNECTION_DELAY = 100;
    private static readonly VIEWPORTS = {
        desktop: { width: 1440, height: 900 },
        mobile: { width: 900, height: 1600 }
    } as const;

    private readonly dependencies: RouterSessionServiceDependencies;
    private readonly sessions = new Map<string, RouterSession>();
    private readonly ownerSessions = new Map<string, Set<string>>();
    private readonly ownerLocks = new Map<string, Promise<void>>();
    private readonly pendingOwners = new Set<string>();
    private readonly reservedDisplays = new Set<number>();
    private readonly unfinishedSessions = new Map<string, RouterSessionDraft>();
    private readonly closingSessions = new Map<string, Promise<void>>();
    private stopping = false;

    constructor(dependencies: RouterSessionServiceDependencies) {
        this.dependencies = dependencies;
    }

    /**
     * Creates a router control panel session
     *
     * @param params.ownerId Authenticated user identifier
     * @param params.routerName Router display name
     * @param params.routerIp Router control panel IP address
     * @param [params.routerPassword] Router control panel password
     * @param [params.language] Viewer language
     * @param [params.clientType] Viewer client type
     * @param [params.theme] Viewer theme
     * @returns Created session
     * @throws {ApiError} When the session cannot be created or capacity is exhausted
     */
    async create({
        ownerId,
        routerName,
        routerIp,
        routerPassword,
        language,
        clientType = "desktop",
        theme
    }: CreateRouterSessionParams) {
        return this.createForOwner({ ownerId, routerName, routerIp, routerPassword, language, clientType, theme });
    }

    /**
     * Closes a router control panel session
     *
     * @param params.sessionId Browser session identifier
     * @param [params.ownerId] Authenticated user identifier
     * @throws {ApiError} When the session belongs to another user or cannot be closed
     */
    async close({ sessionId, ownerId }: CloseRouterSessionParams) {
        await this.closeSession({ sessionId, ownerId, reason: "requested" });
    }

    /**
     * Navigates a router control panel session
     *
     * @param params.sessionId Browser session identifier
     * @param params.ownerId Authenticated user identifier
     * @param params.action Navigation action
     * @throws {ApiError} When the session does not exist or navigation fails
     */
    async navigate({ sessionId, ownerId, action }: NavigateRouterSessionParams) {
        const started = performance.now();
        const session = this.sessions.get(sessionId);
        ApiError.handle([
            {
                condition: !session || session.state !== "active" || session.ownerId !== ownerId,
                execute: () => {
                    if (session && session.ownerId !== ownerId) {
                        DefaultRouterSessionService.LOGGER.warn({
                            event: authorizationDenied,
                            message: "Authenticated user attempted to navigate another user's router session",
                            context: `User: ${ownerId}\nSession: ${sessionId}`
                        });
                    }
                },
                message: "La sesión de panel de router no existe",
                status: 404,
                apiError: routerSessionNotFound
            }
        ]);

        const activeSession = session!;
        try {
            const { page } = activeSession;
            if (action === "back" && (!activeSession.initialUrl || page.url() === activeSession.initialUrl)) {
                return;
            }

            this.markLoadingInteraction({ session: activeSession });
            switch (action) {
                case "back":
                    await page.goBack({
                        waitUntil: "domcontentloaded",
                        timeout: DefaultRouterSessionService.NAVIGATION_TIMEOUT
                    });
                    break;
                case "reload":
                    await page.reload({
                        waitUntil: "domcontentloaded",
                        timeout: DefaultRouterSessionService.NAVIGATION_TIMEOUT
                    });
                    break;
            }

            DefaultRouterSessionService.LOGGER.info({
                event: sessionNavigated,
                message: "Router panel navigation completed",
                context: `User: ${ownerId}\nSession: ${activeSession.id}\nRouter: ${activeSession.routerName}\nAction: ${action}\nDuration: ${performance.now() - started} ms`
            });
        } catch (error) {
            DefaultRouterSessionService.LOGGER.error({
                event: sessionOperationFailed,
                message: "Router panel navigation failed",
                context: `User: ${ownerId}\nSession: ${activeSession.id}\nRouter: ${activeSession.routerName}`,
                error
            });
            throw new ApiError({
                message: "No se ha podido navegar en el panel de router",
                apiError: routerSessionFailed,
                cause: error
            });
        }
    }

    /**
     * Renews a router control panel session inactivity timeout
     *
     * @param params.sessionId Browser session identifier
     */
    refresh({ sessionId }: RefreshRouterSessionParams) {
        const session = this.sessions.get(sessionId);
        if (!session || session.state !== "active") {
            return;
        }

        this.scheduleClose({ session });
    }

    /**
     * Opens a VNC socket for a router control panel session
     *
     * @param params.sessionId Browser session identifier
     * @param params.token Viewer token
     * @param [params.signal] Connection cancellation signal
     * @returns Connected VNC socket
     * @throws {ApiError} When the session or token is invalid, or VNC capacity is exhausted
     */
    async openVncSocket({ sessionId, token, signal }: OpenRouterSessionVncSocketParams) {
        const session = this.getSession({ sessionId, token });
        ApiError.handle([
            {
                condition: session.vncConnectionCount >= maxVncConnectionsPerSession,
                execute: () => {
                    DefaultRouterSessionService.LOGGER.info({
                        event: vncCapacityReached,
                        message: "Router panel VNC connection limit reached",
                        context: `User: ${session.ownerId}\nSession: ${session.id}\nRouter: ${session.routerName}\nLimit: ${maxVncConnectionsPerSession}`
                    });
                },
                message: "La sesión de panel de router ya tiene el máximo de conexiones VNC",
                status: 429,
                apiError: routerSessionConnectionCapacityReached
            }
        ]);

        session.vncConnectionCount += 1;
        this.scheduleClose({ session });
        const connectionSignal = signal
            ? AbortSignal.any([signal, session.lifecycle.signal])
            : session.lifecycle.signal;
        try {
            const vncSocket = await DefaultRouterSessionService.connectSocket({
                connection: { host: "127.0.0.1", port: session.vncPort },
                signal: connectionSignal,
                attempts: DefaultRouterSessionService.VNC_CONNECTION_ATTEMPTS,
                delayMs: DefaultRouterSessionService.VNC_CONNECTION_DELAY
            });
            const disconnect = addAbortListener(connectionSignal, () => {
                vncSocket.destroy();
            });
            vncSocket.once("close", () => {
                disconnect[Symbol.dispose]();
                session.vncConnectionCount -= 1;
            });
            return vncSocket;
        } catch (error) {
            session.vncConnectionCount -= 1;
            if (signal?.aborted || session.lifecycle.signal.aborted) {
                throw error;
            }

            DefaultRouterSessionService.LOGGER.error({
                event: vncConnectionFailed,
                message: "VNC connection failed",
                context: `User: ${session.ownerId}\nSession: ${session.id}\nRouter: ${session.routerName}`,
                error
            });
            throw new ApiError({
                message: "No se ha podido abrir la conexión VNC",
                apiError: routerSessionFailed,
                cause: error
            });
        }
    }

    /**
     * Subscribes to router control panel status updates
     *
     * @param params.sessionId Browser session identifier
     * @param params.token Viewer token
     * @param params.listener Status update listener
     * @param [params.onClose] Callback invoked when the session closes
     * @returns Function that removes the subscription
     * @throws {ApiError} When the session or token is invalid
     */
    subscribe({ sessionId, token, listener, onClose }: SubscribeRouterSessionStatusParams) {
        const session = this.getSession({ sessionId, token });
        session.statusListeners.add(listener);
        listener({ loading: session.loading });
        const closing = onClose ? addAbortListener(session.lifecycle.signal, onClose) : undefined;
        return () => {
            closing?.[Symbol.dispose]();
            return session.statusListeners.delete(listener);
        };
    }

    /**
     * Marks a viewer interaction for a router control panel session
     *
     * @param params.sessionId Browser session identifier
     * @param params.token Viewer token
     * @throws {ApiError} When the session or token is invalid
     */
    markInteraction({ sessionId, token }: MarkRouterSessionInteractionParams) {
        const session = this.getSession({ sessionId, token });
        this.markLoadingInteraction({ session });
    }

    /**
     * Closes every active router control panel session
     */
    async closeAll() {
        this.stopping = true;
        for (const session of this.unfinishedSessions.values()) {
            session.startupAbort.abort();
        }

        await Promise.allSettled([...this.ownerLocks.values()]);
        await Promise.allSettled(
            [...this.sessions.keys()].map((sessionId) => {
                return this.closeSession({ sessionId, reason: "shutdown" });
            })
        );
        await this.retryUnfinishedSessions();
    }

    /**
     * Returns the number of registered sessions whose resources remain allocated
     *
     * @returns Registered session count
     */
    get activeSessionCount(): number {
        return this.sessions.size;
    }

    /**
     * Shares concurrent close requests for the same session
     *
     * @param params.sessionId Session identifier
     * @param [params.ownerId] Authenticated user identifier
     * @param params.reason Close reason
     */
    private async closeSession({ sessionId, ownerId, reason }: CloseRouterSessionInternalParams): Promise<void> {
        const session = this.sessions.get(sessionId);
        if (!session) {
            return;
        }

        ApiError.handle([
            {
                condition: ownerId !== undefined && session.ownerId !== ownerId,
                execute: () => {
                    DefaultRouterSessionService.LOGGER.warn({
                        event: authorizationDenied,
                        message: "Authenticated user attempted to close another user's router session",
                        context: `User: ${ownerId}\nSession: ${sessionId}`
                    });
                },
                message: "La sesión de panel de router no existe",
                status: 404,
                apiError: routerSessionNotFound
            }
        ]);
        const pending = this.closingSessions.get(sessionId);
        if (pending) {
            await pending;
            return;
        }

        const closing = this.releaseSession({ session, reason }).finally(() => {
            this.closingSessions.delete(sessionId);
        });
        this.closingSessions.set(sessionId, closing);
        await closing;
    }

    /**
     * Releases a session after every owned resource has stopped
     *
     * @param params.session Session whose resources must be released
     * @param params.reason Close reason
     */
    private async releaseSession({ session, reason }: ReleaseRouterSessionParams): Promise<void> {
        const { id: sessionId, ownerId } = session;
        const started = performance.now();
        try {
            await this.cleanupSession({ session });
            this.sessions.delete(sessionId);
            const ownerSessions = this.ownerSessions.get(ownerId);
            ownerSessions?.delete(sessionId);
            if (!ownerSessions?.size) {
                this.ownerSessions.delete(ownerId);
            }

            this.dependencies.onSessionClosed();
            DefaultRouterSessionService.LOGGER.info({
                event: sessionClosed,
                message: "Router panel session closed",
                context: `User: ${session.ownerId}\nSession: ${session.id}\nRouter: ${session.routerName}\nReason: ${reason}\nLifetime: ${performance.now() - session.startedAt} ms\nCleanup duration: ${performance.now() - started} ms`
            });
        } catch (error) {
            DefaultRouterSessionService.LOGGER.error({
                event: sessionOperationFailed,
                message: "Router panel session close failed",
                context: `User: ${session.ownerId}\nSession: ${session.id}\nRouter: ${session.routerName}`,
                error
            });
            throw new ApiError({
                message: "No se ha podido cerrar la sesión del panel de router",
                apiError: routerSessionFailed,
                cause: error
            });
        }
    }

    /**
     * Serializes creation and replacement for an owner
     *
     * @param params.ownerId Authenticated user identifier
     * @param params.routerName Router display name
     * @param params.routerIp Router hostname
     * @param [params.routerPassword] Router password
     * @param [params.language] Viewer language
     * @param params.clientType Viewer client type
     * @param [params.theme] Viewer theme
     * @returns Created session
     */
    private async createForOwner({
        ownerId,
        routerName,
        routerIp,
        routerPassword,
        language,
        clientType,
        theme
    }: CreateRouterSessionInternalParams): Promise<RouterSessionResponse> {
        const previous = this.ownerLocks.get(ownerId) ?? Promise.resolve();
        let release: () => void = () => {};
        const lock = new Promise<void>((resolve) => {
            release = resolve;
        });
        this.ownerLocks.set(ownerId, lock);
        await previous;
        try {
            this.assertRunning();
            await this.retryUnfinishedSessions();
            this.assertRunning();
            const ownerSessions = this.ownerSessions.get(ownerId) ?? new Set<string>();
            const unfinishedSessions = [...this.unfinishedSessions.values()];
            const activeOwners = new Set([
                ...this.ownerSessions.keys(),
                ...this.pendingOwners,
                ...unfinishedSessions.map(({ ownerId }) => ownerId)
            ]);
            ApiError.handle([
                {
                    condition:
                        unfinishedSessions.some(({ ownerId: unfinishedOwnerId }) => unfinishedOwnerId === ownerId) ||
                        (!activeOwners.has(ownerId) && activeOwners.size >= maxActiveUsers),
                    execute: () => {
                        DefaultRouterSessionService.LOGGER.info({
                            event: sessionCapacityReached,
                            message: "Router panel active user capacity reached",
                            context: `User: ${ownerId}\nLimit: ${maxActiveUsers}`
                        });
                    },
                    message: "Se ha alcanzado el número máximo de sesiones activas",
                    status: 429,
                    apiError: routerSessionCapacityReached
                }
            ]);
            this.pendingOwners.add(ownerId);
            if (ownerSessions.size >= maxSessionsPerUser) {
                DefaultRouterSessionService.LOGGER.info({
                    event: sessionCapacityReached,
                    message: "Router panel per-user session limit reached",
                    context: `User: ${ownerId}\nActive sessions: ${ownerSessions.size}\nLimit: ${maxSessionsPerUser}`
                });
                await Promise.all(
                    [...ownerSessions].map((sessionId) => this.closeSession({ sessionId, reason: "replaced" }))
                );
            }

            return await this.createSession({
                ownerId,
                routerName,
                routerIp,
                routerPassword,
                language,
                clientType,
                theme
            });
        } finally {
            this.pendingOwners.delete(ownerId);
            release();
            if (this.ownerLocks.get(ownerId) === lock) {
                this.ownerLocks.delete(ownerId);
            }
        }
    }

    /**
     * Acquires session resources before publishing the ready viewer
     *
     * @param params.ownerId Authenticated user identifier
     * @param params.routerName Router display name
     * @param params.routerIp Router hostname
     * @param [params.routerPassword] Router password
     * @param [params.language] Viewer language
     * @param params.clientType Viewer client type
     * @param [params.theme] Viewer theme
     * @returns Created session
     */
    private async createSession({
        ownerId,
        routerName,
        routerIp,
        routerPassword,
        language,
        clientType,
        theme
    }: CreateRouterSessionInternalParams): Promise<RouterSessionResponse> {
        const started = performance.now();
        const id = randomUUID();
        const token = this.dependencies.tokenProvider.create({ payload: { sid: id } });
        const display = this.reserveDisplay();
        const vncPort = vncPortBase + display - displayBase;
        const { width, height } = DefaultRouterSessionService.VIEWPORTS[clientType];
        const session: RouterSessionDraft = {
            id,
            ownerId,
            startedAt: started,
            routerName,
            language,
            display,
            vncPort,
            profileDir: null,
            initialUrl: null,
            loading: false,
            loadingUntil: 0,
            loadingRequests: new Set(),
            vncConnectionCount: 0,
            statusListeners: new Set(),
            state: "preparing",
            lifecycle: new AbortController(),
            startupAbort: new AbortController()
        };
        this.unfinishedSessions.set(id, session);
        try {
            const profileDir = await mkdtemp(path.join(tmpdir(), "router-cpanel-"));
            session.profileDir = profileDir;
            session.startupAbort.signal.throwIfAborted();
            const xvfb = await this.startProcess({
                session,
                command: "Xvfb",
                args: [`:${display}`, "-screen", "0", `${width}x${height}x24`, "-nolisten", "tcp"]
            });
            session.xvfb = xvfb;
            const displaySocket = await DefaultRouterSessionService.connectSocket({
                connection: { path: `/tmp/.X11-unix/X${session.display}` },
                attempts: DefaultRouterSessionService.VNC_CONNECTION_ATTEMPTS,
                delayMs: DefaultRouterSessionService.VNC_CONNECTION_DELAY,
                signal: session.startupAbort.signal
            });
            displaySocket.destroy();
            const browser = await puppeteer.launch({
                signal: session.startupAbort.signal,
                executablePath: chromePath,
                headless: false,
                ignoreDefaultArgs: ["--enable-automation"],
                userDataDir: session.profileDir,
                env: {
                    ...process.env,
                    DISPLAY: `:${display}`,
                    HOME: session.profileDir,
                    XDG_CACHE_HOME: `${session.profileDir}/cache`,
                    XDG_CONFIG_HOME: `${session.profileDir}/config`,
                    XDG_DATA_HOME: `${session.profileDir}/data`,
                    XDG_RUNTIME_DIR: session.profileDir
                },
                args: [
                    "--no-sandbox",
                    "--disable-setuid-sandbox",
                    "--disable-dev-shm-usage",
                    "--disable-infobars",
                    "--kiosk",
                    "--window-position=0,0",
                    `--window-size=${width},${height}`
                ]
            });
            session.browser = browser;
            browser.once("disconnected", () => {
                this.processFailed({
                    session,
                    command: "Chromium",
                    error: new Error("Browser disconnected unexpectedly")
                });
            });
            session.startupAbort.signal.throwIfAborted();
            const [initialPage] = await browser.pages();
            const page = initialPage ?? (await browser.newPage());
            session.page = page;
            await page.setViewport({ width, height });
            await page.goto(`http://${routerIp}`, {
                waitUntil: "domcontentloaded",
                timeout: DefaultRouterSessionService.NAVIGATION_TIMEOUT,
                signal: session.startupAbort.signal
            });
            if (routerPassword === undefined) {
                session.initialUrl = page.url();
            }

            const vnc = await this.startProcess({
                session,
                command: "x11vnc",
                args: ["-display", `:${display}`, "-localhost", "-forever", "-shared", "-rfbport", String(vncPort)]
            });
            session.vnc = vnc;
            const ready = await DefaultRouterSessionService.connectSocket({
                connection: { host: "127.0.0.1", port: session.vncPort },
                attempts: DefaultRouterSessionService.VNC_CONNECTION_ATTEMPTS,
                delayMs: DefaultRouterSessionService.VNC_CONNECTION_DELAY,
                signal: session.startupAbort.signal
            });
            ready.destroy();
            session.startupAbort.signal.throwIfAborted();
            this.assertRunning();
            const activeSession: RouterSession = { ...session, state: "active", profileDir, xvfb, browser, page, vnc };
            this.watchPageLoading({ page, session: activeSession });
            this.sessions.set(id, activeSession);
            this.unfinishedSessions.delete(id);
            this.dependencies.onSessionCreated();
            const ownerSessions = this.ownerSessions.get(ownerId) ?? new Set();
            ownerSessions.add(id);
            this.ownerSessions.set(ownerId, ownerSessions);
            this.scheduleClose({ session: activeSession });
            if (routerPassword !== undefined) {
                activeSession.autoLoginAbort = new AbortController();
                void this.autofillPassword({
                    page,
                    password: routerPassword,
                    routerIp,
                    session: activeSession,
                    signal: activeSession.autoLoginAbort.signal
                }).catch((error: unknown) => {
                    if (!activeSession.autoLoginAbort?.signal.aborted) {
                        DefaultRouterSessionService.LOGGER.error({
                            event: sessionAutofillFailed,
                            message: "Router panel autofill failed",
                            context: `User: ${ownerId}\nSession: ${id}\nRouter: ${routerName}`,
                            error,
                            redact: [routerPassword]
                        });
                    }
                });
            }

            DefaultRouterSessionService.LOGGER.info({
                event: sessionCreated,
                message: "Router panel session created",
                context: `User: ${ownerId}\nSession: ${id}\nRouter: ${routerName}\nDuration: ${performance.now() - started} ms`
            });
            return {
                id,
                url: DefaultRouterSessionService.getViewerUrl({
                    id,
                    token,
                    routerName: activeSession.routerName,
                    language: activeSession.language,
                    clientType,
                    theme
                }),
                expiresAt: new Date(Date.now() + sessionInactivityTimeout).toISOString()
            };
        } catch (error) {
            await this.cleanupDraft(session);

            if (!this.stopping || session.failure) {
                DefaultRouterSessionService.LOGGER.error({
                    event: sessionOperationFailed,
                    message: "Router panel session creation failed",
                    context: `User: ${ownerId}\nSession: ${id}\nRouter: ${routerName}`,
                    error: session.failure ?? error,
                    redact: [routerIp, routerPassword ?? ""]
                });
            }

            throw new ApiError({
                message: "No se ha podido crear la sesión del panel de router",
                apiError: routerSessionFailed,
                cause: session.failure ?? error
            });
        }
    }

    private async retryUnfinishedSessions(): Promise<void> {
        const drafts = [...this.unfinishedSessions.values()].filter(({ state }) => state === "closing");
        await Promise.all(drafts.map((session) => this.cleanupDraft(session)));
    }

    /**
     * Shares cleanup attempts for an unfinished session and retains its reservation on failure
     *
     * @param session Unfinished session
     */
    private async cleanupDraft(session: RouterSessionDraft): Promise<void> {
        const { id, ownerId, routerName } = session;
        const pending = this.closingSessions.get(id);
        if (pending) {
            await pending;
            return;
        }

        const closing = this.cleanupSession({ session })
            .then(() => {
                this.unfinishedSessions.delete(id);
            })
            .catch((error: unknown) => {
                DefaultRouterSessionService.LOGGER.warn({
                    event: sessionCleanupFailed,
                    message: "Unfinished router panel session cleanup failed",
                    context: `User: ${ownerId}\nSession: ${id}\nRouter: ${routerName}`,
                    error
                });
            })
            .finally(() => {
                this.closingSessions.delete(id);
            });
        this.closingSessions.set(id, closing);
        await closing;
    }

    private scheduleClose({ session }: ScheduleRouterSessionCloseParams): void {
        clearTimeout(session.timeout);
        const timeout = setTimeout(() => {
            void this.closeSession({ sessionId: session.id, reason: "expired" }).catch((error: unknown) => {
                if (!(error instanceof ApiError)) {
                    DefaultRouterSessionService.LOGGER.error({
                        event: sessionCleanupFailed,
                        message: "Router panel session expiration failed",
                        error
                    });
                }
            });
        }, sessionInactivityTimeout);
        timeout.unref();
        session.timeout = timeout;
    }

    /**
     * Waits for router password fields and reports persistent frame failures
     *
     * @param params.page Router page
     * @param params.password Router password
     * @param params.routerIp Router hostname
     * @param params.session Active session
     * @param params.signal Cancellation signal
     */
    private async autofillPassword({
        page,
        password,
        routerIp,
        session,
        signal
    }: AutofillRouterPasswordParams): Promise<void> {
        const state = { failures: 0 };
        while (!signal.aborted) {
            if (new URL(page.url()).hostname === routerIp) {
                const { matched } = await this.checkRouterFrames({
                    page,
                    routerIp,
                    state,
                    check: (frame) => this.fillPassword({ frame, password, routerIp })
                });
                if (matched) {
                    await this.captureInitialUrl({ page, session, signal, routerIp });
                    return;
                }
            }

            await delay(DefaultRouterSessionService.AUTO_LOGIN_INTERVAL, undefined, { signal });
        }
    }

    /**
     * Checks only router-owned frames and retains consecutive evaluation failures
     *
     * @param params.page Router page
     * @param params.routerIp Router hostname
     * @param params.state Consecutive failure count
     * @param params.check Frame operation
     * @returns Frame match and evaluation completeness
     */
    private async checkRouterFrames({
        page,
        routerIp,
        state,
        check
    }: RouterFrameCheckParams): Promise<RouterFrameCheckResult> {
        const frames = page.frames().filter((frame) => {
            try {
                return new URL(frame.url()).hostname === routerIp;
            } catch {
                return false;
            }
        });
        const results = await Promise.allSettled(frames.map(check));
        const matched = results.some((result) => result.status === "fulfilled" && result.value);
        const failures = results.filter((result) => result.status === "rejected");
        state.failures = failures.length && !matched ? state.failures + 1 : 0;
        ApiError.handle([
            {
                condition: state.failures >= DefaultRouterSessionService.AUTO_LOGIN_ERRORS,
                execute: () => {
                    throw new Error("Router frame evaluation failed repeatedly", {
                        cause: failures.map(({ reason }) => reason)
                    });
                }
            }
        ]);
        return { matched, complete: failures.length === 0 };
    }

    private async fillPassword({ frame, password, routerIp }: FillRouterPasswordParams): Promise<boolean> {
        return frame.evaluate(
            ({ password, routerIp, passwordSelector, submitSelector }: RouterPasswordInput) => {
                if (location.hostname !== routerIp) {
                    return false;
                }

                const passwordInput = document.querySelector(passwordSelector);
                if (!(passwordInput instanceof HTMLInputElement)) {
                    return false;
                }

                const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
                valueSetter?.call(passwordInput, password);
                passwordInput.dispatchEvent(new Event("input", { bubbles: true }));
                passwordInput.dispatchEvent(new Event("change", { bubbles: true }));
                const form = passwordInput.closest("form");
                setTimeout(() => {
                    const submitButton = form?.querySelector(submitSelector) ?? document.querySelector(submitSelector);
                    if (submitButton instanceof HTMLElement) {
                        submitButton.click();
                    }
                }, 100);
                return true;
            },
            {
                password,
                routerIp,
                passwordSelector: DefaultRouterSessionService.PASSWORD_SELECTOR,
                submitSelector: DefaultRouterSessionService.SUBMIT_SELECTOR
            }
        );
    }

    /**
     * Captures the landing URL after the password form disappears or navigation finishes
     *
     * @param params.page Router page
     * @param params.session Active session
     * @param params.signal Cancellation signal
     * @param params.routerIp Router hostname
     */
    private async captureInitialUrl({ page, session, signal, routerIp }: CaptureInitialUrlParams): Promise<void> {
        const loginUrl = page.url();
        const timeout = Date.now() + DefaultRouterSessionService.AUTO_LOGIN_TIMEOUT;
        const state = { failures: 0 };
        while (!signal.aborted && Date.now() < timeout) {
            await delay(DefaultRouterSessionService.AUTO_LOGIN_INTERVAL, undefined, { signal });
            const { matched, complete } = await this.checkRouterFrames({
                page,
                routerIp,
                state,
                check: (frame) => {
                    return frame.evaluate(
                        (passwordSelector) => document.querySelector(passwordSelector) !== null,
                        DefaultRouterSessionService.PASSWORD_SELECTOR
                    );
                }
            });
            if (page.url() !== loginUrl || (complete && !matched)) {
                break;
            }
        }

        if (!signal.aborted) {
            session.initialUrl = page.url();
        }
    }

    private getSession({ sessionId, token }: GetRouterSessionParams): RouterSession {
        const { sid } = this.dependencies.tokenProvider.verify({ token });
        const session = this.sessions.get(sid);
        ApiError.handle([
            {
                condition: !session || sid !== sessionId || session.state !== "active",
                message: "La sesión de panel de router no es válida",
                status: 401,
                apiError: routerSessionInvalid
            }
        ]);
        return session!;
    }

    /**
     * Publishes loading transitions for requests triggered by viewer interactions
     *
     * @param params.page Router page
     * @param params.session Active session
     */
    private watchPageLoading({ page, session }: WatchRouterPageLoadingParams): void {
        const isTrackedRequest = (request: HTTPRequest): boolean => {
            return DefaultRouterSessionService.LOADING_RESOURCE_TYPES.includes(request.resourceType());
        };
        const settleRequest = (request: HTTPRequest): void => {
            if (!session.loadingRequests.delete(request) || session.loadingRequests.size > 0) {
                return;
            }

            clearTimeout(session.loadingTimeout);
            session.loadingTimeout = setTimeout(
                () => this.setLoading({ session, loading: false }),
                DefaultRouterSessionService.LOADING_CLEAR_DELAY
            );
        };
        page.on("request", (request) => {
            if (!isTrackedRequest(request) || Date.now() > session.loadingUntil) {
                return;
            }

            clearTimeout(session.loadingTimeout);
            session.loadingRequests.add(request);
            this.setLoading({ session, loading: true });
        });
        page.on("requestfinished", settleRequest);
        page.on("requestfailed", settleRequest);
    }

    private setLoading({ session, loading }: SetRouterSessionLoadingParams): void {
        if (session.loading === loading) {
            return;
        }

        session.loading = loading;
        session.statusListeners.forEach((listener) => listener({ loading }));
    }

    private markLoadingInteraction({ session }: MarkRouterSessionLoadingParams): void {
        session.loadingUntil = Date.now() + DefaultRouterSessionService.LOADING_INTERACTION_TIMEOUT;
    }

    private assertRunning(): void {
        ApiError.handle([
            {
                condition: this.stopping,
                message: "El servicio de paneles se está cerrando",
                status: 503,
                apiError: routerSessionFailed
            }
        ]);
    }

    private reserveDisplay(): number {
        let display = displayBase;
        while (this.reservedDisplays.has(display)) {
            display += 1;
        }

        ApiError.handle([
            {
                condition: vncPortBase + display - displayBase > 65535,
                message: "Se ha alcanzado el número máximo de sesiones activas",
                status: 429,
                apiError: routerSessionCapacityReached
            }
        ]);
        this.reservedDisplays.add(display);
        return display;
    }

    /**
     * Starts an owned process and retains its failure diagnostics
     *
     * @param params.session Session acquiring the process
     * @param params.command Executable name
     * @param params.args Executable arguments
     * @returns Started child process
     */
    private async startProcess({ session, command, args }: StartProcessParams): Promise<ChildProcess> {
        const childProcess = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
        let diagnostic = "";
        childProcess.stderr?.setEncoding("utf8");
        childProcess.stderr?.on("data", (text: string) => {
            diagnostic += text;
        });
        childProcess.stderr?.on("error", (error) => {
            this.processFailed({ session, command, error });
        });
        childProcess.on("error", (error) => {
            this.processFailed({ session, command, error });
        });
        childProcess.once("exit", (code, signal) => {
            this.processFailed({
                session,
                command,
                error: new Error(
                    `${command} exited (code: ${code}, signal: ${signal})${diagnostic ? `: ${diagnostic}` : ""}`
                )
            });
        });
        await once(childProcess, "spawn");
        return childProcess;
    }

    /**
     * Aborts startup or closes an active session when an owned process fails
     *
     * @param params.session Owning session
     * @param params.command Failed executable
     * @param params.error Original failure
     */
    private processFailed({ session, command, error }: RouterSessionFailureParams): void {
        if (session.lifecycle.signal.aborted || session.state === "closing" || session.state === "closed") {
            return;
        }

        const active = this.sessions.get(session.id);
        if (!active) {
            session.failure ??= error;
            if ("startupAbort" in session) {
                session.startupAbort.abort(error);
            }

            return;
        }

        DefaultRouterSessionService.LOGGER.error({
            event: sessionProcessFailed,
            message: "Router panel process failed",
            context: `User: ${session.ownerId}\nSession: ${session.id}\nRouter: ${session.routerName}\nProcess: ${command}`,
            error
        });
        void this.closeSession({ sessionId: session.id, reason: "process_failed" }).catch(() => {});
    }

    /**
     * Connects to an owned display or VNC endpoint with bounded retries
     *
     * @param params.connection Local endpoint
     * @param params.attempts Maximum connection attempts
     * @param params.delayMs Delay between attempts
     * @param [params.signal] Connection cancellation signal
     * @returns Connected socket
     */
    private static async connectSocket({
        connection,
        attempts,
        delayMs,
        signal
    }: ConnectRouterSocketParams): Promise<Socket> {
        let error: unknown;
        for (let attempt = 0; attempt < attempts; attempt += 1) {
            signal?.throwIfAborted();
            let socket;
            try {
                socket = createConnection(connection);
                await once(socket, "connect", { signal });
                signal?.throwIfAborted();
                return socket;
            } catch (err) {
                socket?.destroy();
                signal?.throwIfAborted();
                error = err;
                if (attempt + 1 < attempts) {
                    await delay(delayMs, undefined, { signal });
                }
            }
        }

        throw error;
    }

    /**
     * Waits for process termination before its resources can be reused
     *
     * @param [params.process] Owned child process
     */
    private static async stopProcess({ process }: RouterSessionProcessParams): Promise<void> {
        if (!process || process.exitCode !== null || process.signalCode !== null) {
            return;
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), DefaultRouterSessionService.PROCESS_CLOSE_TIMEOUT);
        const closed = once(process, "close", { signal: controller.signal });
        try {
            process.kill("SIGKILL");
            await closed;
        } finally {
            clearTimeout(timeout);
            controller.abort();
            await closed.catch(() => {});
        }
    }

    /**
     * Falls back to process termination when browser cleanup fails or stalls
     *
     * @param params.session Owning session
     */
    private async closeBrowser({ session }: CleanupRouterSessionParams): Promise<void> {
        if (!session.browser) {
            return;
        }

        let timeout: NodeJS.Timeout | undefined;
        try {
            await Promise.race([
                session.browser.close(),
                new Promise<never>((_, reject) => {
                    timeout = setTimeout(
                        () => reject(new Error("Browser cleanup timed out")),
                        DefaultRouterSessionService.PROCESS_CLOSE_TIMEOUT
                    );
                })
            ]);
        } catch (error) {
            const process = session.browser.process();
            if (!process) {
                throw error;
            }

            await DefaultRouterSessionService.stopProcess({ process });
            DefaultRouterSessionService.LOGGER.warn({
                event: sessionCleanupFailed,
                message: "Router panel browser required forced termination",
                context: `User: ${session.ownerId}\nSession: ${session.id}\nRouter: ${session.routerName}`,
                error
            });
        } finally {
            clearTimeout(timeout);
        }
    }

    /**
     * Attempts every cleanup step before releasing the display reservation
     *
     * @param params.session Session whose resources must be stopped
     */
    private async cleanupSession({ session }: CleanupRouterSessionParams): Promise<void> {
        session.state = "closing";
        clearTimeout(session.timeout);
        clearTimeout(session.loadingTimeout);
        session.autoLoginAbort?.abort();
        session.lifecycle.abort();
        if ("startupAbort" in session) {
            session.startupAbort.abort();
        }

        const results = await Promise.allSettled([
            this.closeBrowser({ session }),
            DefaultRouterSessionService.stopProcess({ process: session.vnc }),
            DefaultRouterSessionService.stopProcess({ process: session.xvfb })
        ]);
        const failures = results.filter((result) => result.status === "rejected");
        if (failures.length) {
            throw failures.length === 1
                ? failures[0].reason
                : new Error("Router session cleanup failed", { cause: failures.map(({ reason }) => reason) });
        }

        if (session.profileDir) {
            await rm(session.profileDir, { recursive: true, force: true });
        }

        session.state = "closed";
        this.reservedDisplays.delete(session.display);
    }

    private static getViewerUrl({ id, token, routerName, language, clientType, theme }: GetViewerUrlParams): string {
        const query = new URLSearchParams({
            autoconnect: "true",
            path: `/vnc/${id}/socket?token=${token}`,
            status: `/vnc/${id}/status?token=${token}`,
            resize: "remote",
            title: routerName,
            client: clientType,
            theme: theme ?? "dark"
        });
        if (language) {
            query.set("language", language);
        }

        return new URL(`/viewer/?${query}`, publicUrl).href;
    }
}
