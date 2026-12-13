import type { NetConnectOpts } from "node:net";
import type { ChildProcess } from "node:child_process";
import type { Browser, Frame, HTTPRequest, Page } from "puppeteer-core";
import type TokenProvider from "../../utils/token-providers/token-provider.js";
import type {
    CreateRouterSessionParams,
    RouterClientType,
    RouterSessionStatusListener,
    OpenRouterSessionVncSocketParams,
    CloseRouterSessionParams
} from "./router-session-service.js";

export type RouterSessionTokenPayload = {
    sid: string;
};

export type RouterSession = {
    id: string;
    ownerId: string;
    startedAt: number;
    routerName: string;
    language?: string;
    display: number;
    vncPort: number;
    profileDir: string;
    initialUrl: string | null;
    loading: boolean;
    loadingUntil: number;
    loadingRequests: Set<HTTPRequest>;
    vncConnectionCount: number;
    statusListeners: Set<RouterSessionStatusListener>;
    xvfb: ChildProcess;
    browser: Browser;
    page: Page;
    vnc: ChildProcess;
    timeout?: NodeJS.Timeout;
    loadingTimeout?: NodeJS.Timeout;
    autoLoginAbort?: AbortController;
    lifecycle: AbortController;
    state: "active" | "closing" | "closed";
    failure?: Error;
};

export type RouterSessionServiceDependencies = {
    tokenProvider: TokenProvider<RouterSessionTokenPayload>;
    onSessionCreated: () => void;
    onSessionClosed: () => void;
};

export type CreateRouterSessionInternalParams = CreateRouterSessionParams & {
    clientType: RouterClientType;
};

export type RouterSessionDraft = Omit<RouterSession, "state" | "profileDir" | "xvfb" | "browser" | "page" | "vnc"> & {
    state: "preparing" | "closing" | "closed";
    startupAbort: AbortController;
    profileDir: string | null;
    xvfb?: ChildProcess;
    browser?: Browser;
    page?: Page;
    vnc?: ChildProcess;
};

export type RouterSessionParams = { session: RouterSession | RouterSessionDraft };

export type StartProcessParams = RouterSessionParams & {
    command: string;
    args: string[];
};

export type ConnectRouterSocketParams = {
    connection: NetConnectOpts;
    attempts: number;
    delayMs: number;
    signal?: AbortSignal;
};

export type GetViewerUrlParams = Pick<
    CreateRouterSessionInternalParams,
    "routerName" | "language" | "clientType" | "theme"
> & {
    id: string;
    token: string;
};

export type GetRouterSessionParams = Pick<OpenRouterSessionVncSocketParams, "sessionId" | "token">;

export type CloseRouterSessionInternalParams = CloseRouterSessionParams & {
    reason: "requested" | "expired" | "replaced" | "shutdown" | "process_failed";
};

export type ReleaseRouterSessionParams = ScheduleRouterSessionCloseParams &
    Pick<CloseRouterSessionInternalParams, "reason">;

export type RouterSessionProcessParams = { process?: ChildProcess };

export type ScheduleRouterSessionCloseParams = { session: RouterSession };

export type AutofillRouterPasswordParams = {
    page: Page;
    password: string;
    routerIp: string;
    session: RouterSession;
    signal: AbortSignal;
};

export type FillRouterPasswordParams = Pick<AutofillRouterPasswordParams, "password" | "routerIp" | "signal"> & {
    frame: Frame;
};

export type RouterPasswordInput = Pick<AutofillRouterPasswordParams, "password" | "routerIp"> & {
    passwordSelector: string;
    submitSelector: string;
};

export type CaptureInitialUrlParams = Pick<AutofillRouterPasswordParams, "page" | "session" | "signal" | "routerIp">;

export type WatchRouterPageLoadingParams = { page: Page; session: RouterSession };

export type SetRouterSessionLoadingParams = { session: RouterSession; loading: boolean };

export type MarkRouterSessionLoadingParams = ScheduleRouterSessionCloseParams;

export type CleanupRouterSessionParams = RouterSessionParams;

export type RouterSessionFailureParams = RouterSessionParams & { error: Error; command: string };

export type RouterFrameCheckParams = Pick<AutofillRouterPasswordParams, "page" | "routerIp"> & {
    state: { failures: number };
    check: (frame: Frame) => Promise<boolean>;
};

export type RouterFrameCheckResult = { matched: boolean; complete: boolean };
