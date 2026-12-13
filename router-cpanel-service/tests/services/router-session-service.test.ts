import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
    RouterSessionTestBrowser,
    RouterSessionTestChildProcess,
    RouterSessionTestMocks,
    RouterSessionTestPage,
    RouterSessionTestSocket
} from "../types/router-session-service.js";

const mocks = vi.hoisted<RouterSessionTestMocks>(() => ({
    mkdtemp: vi.fn(),
    rm: vi.fn(),
    launch: vi.fn(),
    createConnection: vi.fn(),
    spawn: vi.fn(),
    browser: { pages: vi.fn(), newPage: vi.fn(), close: vi.fn(), once: vi.fn(), process: vi.fn() },
    page: {
        on: vi.fn(),
        setViewport: vi.fn(),
        goto: vi.fn(),
        url: vi.fn(() => "http://router.local"),
        frames: vi.fn(() => []),
        goBack: vi.fn(),
        reload: vi.fn()
    }
}));

vi.mock("../../src/config/environment.js", () => ({
    default: {
        publicUrl: "https://router-cpanel.example",
        chromePath: "/usr/bin/chromium",
        displayBase: 100,
        vncPortBase: 5900,
        maxActiveUsers: 1,
        maxSessionsPerUser: 1,
        maxVncConnectionsPerSession: 1,
        sessionInactivityTimeout: 600_000,
        jwtAccessTokenExpiresIn: "30min"
    }
}));

vi.mock("node:fs/promises", () => ({ mkdtemp: mocks.mkdtemp, rm: mocks.rm }));
vi.mock("node:net", () => ({ createConnection: mocks.createConnection }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("puppeteer-core", () => ({ default: { launch: mocks.launch } }));
const logger = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => logger } }));

import DefaultRouterSessionService from "../../src/services/impl/default-router-session-service.js";
import type TokenProvider from "../../src/utils/token-providers/token-provider.js";
import type { RouterSessionTokenPayload } from "../types/router-session-service.js";
import JwtProvider from "../../src/utils/token-providers/impl/jwt-provider.js";

describe("RouterSessionService", () => {
    let tokenProvider: TokenProvider<RouterSessionTokenPayload>;

    beforeEach(() => {
        const page: RouterSessionTestPage = {
            on: vi.fn(),
            setViewport: vi.fn(),
            goto: vi.fn(),
            url: vi.fn(() => "http://router.local"),
            frames: vi.fn(() => []),
            goBack: vi.fn(),
            reload: vi.fn()
        };
        const browser: RouterSessionTestBrowser = {
            pages: vi.fn().mockResolvedValue([page]),
            newPage: vi.fn().mockResolvedValue(page),
            close: vi.fn().mockResolvedValue(undefined),
            once: vi.fn(),
            process: vi.fn().mockReturnValue(null)
        };
        mocks.browser = browser;
        mocks.page = page;
        mocks.mkdtemp.mockResolvedValue("/tmp/router-cpanel-session");
        mocks.rm.mockResolvedValue(undefined);
        mocks.launch.mockResolvedValue(browser);
        mocks.createConnection.mockImplementation(() => createVncSocket());
        mocks.spawn.mockImplementation(() => createChildProcess());
        tokenProvider = new JwtProvider<RouterSessionTokenPayload>({
            secret: "router-cpanel-jwt-secret",
            expiresIn: "30min"
        });
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.useRealTimers();
    });

    it("should create a mobile viewer session", async () => {
        const service = createService({ tokenProvider });
        const session = await service.create({
            ownerId: "user-id",
            routerName: "Router principal",
            routerIp: "router.local",
            language: "es-ES",
            clientType: "mobile",
            theme: "light"
        });
        const viewerUrl = new URL(session.url);
        expect(viewerUrl.origin).toBe("https://router-cpanel.example");
        expect(viewerUrl.pathname).toBe("/viewer/");
        expect(viewerUrl.searchParams.get("client")).toBe("mobile");
        expect(viewerUrl.searchParams.get("title")).toBe("Router principal");
        expect(viewerUrl.searchParams.get("language")).toBe("es-ES");
        expect(viewerUrl.searchParams.get("theme")).toBe("light");
        expect(viewerUrl.searchParams.get("path")).toMatch(/^\/vnc\/.+\/socket\?token=.+$/);
        expect(mocks.page.setViewport).toHaveBeenCalledWith({ width: 900, height: 1600 });
        expect(mocks.browser.newPage).not.toHaveBeenCalled();
        const token = getViewerToken(session.url);
        expect(tokenProvider.verify({ token })).toMatchObject({ sid: session.id });
        await service.close({ sessionId: session.id });
        await expect(service.openVncSocket({ sessionId: session.id, token })).rejects.toMatchObject({
            code: "ROUTER_SESSION_INVALID",
            status: 401
        });
    });

    it("starts resource monitoring after the first session becomes active", async () => {
        const onSessionCreated = vi.fn();
        const service = new DefaultRouterSessionService({ tokenProvider, onSessionCreated, onSessionClosed: () => {} });
        expect(onSessionCreated).not.toHaveBeenCalled();
        const session = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        expect(onSessionCreated).toHaveBeenCalledOnce();
        expect(service.activeSessionCount).toBe(1);
        await service.close({ sessionId: session.id });
    });

    it("should autofill the router password through a browser frame", async () => {
        const frame = {
            evaluateHandle: vi.fn().mockResolvedValue(submissionResult(true)),
            evaluate: vi.fn(),
            url: () => "http://router.local"
        };
        mocks.page.frames.mockReturnValue([frame]);
        const service = createService({ tokenProvider });
        const session = await service.create({
            ownerId: "user-id",
            routerName: "Router principal",
            routerIp: "router.local",
            routerPassword: "secret",
            language: "es-ES",
            clientType: "desktop"
        });
        await vi.waitFor(() => expect(frame.evaluateHandle).toHaveBeenCalledTimes(1));
        expect(frame.evaluateHandle).toHaveBeenCalledWith(
            expect.any(Function),
            expect.objectContaining({ password: "secret" })
        );
        await service.close({ sessionId: session.id });
    });

    it.each(["native", "external", "implicit", "ambiguous", "separate-form", "ambiguous-forms"] as const)(
        "selects password submission controls by semantics (%s)",
        async (kind) => {
            const loginForm = kind === "ambiguous" ? null : {};
            let filled = "";
            class PasswordInput {
                readonly form = loginForm;
                readonly dispatchEvent = vi.fn();
                readonly checkVisibility = () => true;
                readonly matches = () => false;
                readonly closest = () => null;

                set value(value: string) {
                    filled = value;
                }
            }

            const login = vi.fn();
            const reveal = vi.fn();
            class Button {
                readonly checkVisibility = () => true;
                readonly closest = () => null;

                constructor(
                    readonly click: () => void,
                    readonly identifier: string,
                    readonly submit = false,
                    readonly form = kind === "external" && identifier === "loginBtn" ? null : loginForm,
                    readonly tagName = "BUTTON",
                    readonly type = submit || kind === "implicit" ? "submit" : "button"
                ) {}

                matches(selector: string): boolean {
                    return (
                        (this.submit && selector.includes(`${this.tagName.toLowerCase()}[type="submit"]`)) ||
                        (this.identifier === "loginBtn" && selector.includes('button[data-cy="loginBtn"]'))
                    );
                }

                getAttribute(attribute: string): string | null {
                    if (this.tagName === "INPUT") {
                        return attribute === "class" ? this.identifier : null;
                    }

                    return attribute === "data-cy" ? this.identifier : null;
                }
            }

            const input = new PasswordInput();
            const alternate = vi.fn();
            const identifier = kind === "external" ? "loginBtn" : kind === "ambiguous" ? "loginAction" : "";
            const separateForm = kind === "separate-form" || kind === "ambiguous-forms";
            const loginControl = separateForm
                ? new Button(login, "te_acceso_router_enter", true, {}, "INPUT")
                : new Button(login, identifier, kind === "native");
            const controls = [new Button(reveal, "showPassword"), loginControl];
            if (kind === "ambiguous") {
                controls.push(new Button(alternate, "signInButton"));
            }

            if (kind === "ambiguous-forms") {
                controls.push(new Button(alternate, "alternate", true, {}, "INPUT"));
            }

            const ambiguous = kind === "ambiguous" || kind === "ambiguous-forms";
            const dispose = vi.fn();
            const evaluateHandle = vi.fn(async (callback: (...args: never[]) => unknown, params: object) => {
                const result: Button | boolean = await runInNewContext(`(${callback.toString()})(params)`, {
                    params,
                    location: { hostname: "router.local" },
                    document: {
                        querySelectorAll: (selector: string) => {
                            return selector.startsWith("input") ? [input] : controls;
                        }
                    },
                    HTMLInputElement: PasswordInput,
                    HTMLButtonElement: Button,
                    Event,
                    setTimeout: (callback: () => void) => callback()
                });
                return typeof result === "boolean"
                    ? { ...submissionResult(result), dispose }
                    : { asElement: () => result, dispose };
            });
            mocks.page.frames.mockReturnValue([
                { evaluateHandle, evaluate: vi.fn(), url: () => "http://router.local" }
            ]);
            const service = createService({ tokenProvider });
            const session = await service.create({
                ownerId: "user-id",
                routerName: "Router",
                routerIp: "router.local",
                routerPassword: "secret"
            });
            try {
                await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
                expect(filled).toBe("secret");
                expect(login).toHaveBeenCalledTimes(ambiguous ? 0 : 1);
                expect(reveal).not.toHaveBeenCalled();
                expect(alternate).not.toHaveBeenCalled();
            } finally {
                await service.close({ sessionId: session.id });
            }
        }
    );

    it("should not autofill a page outside the router host", async () => {
        const frame = {
            evaluateHandle: vi.fn().mockResolvedValue(submissionResult(true)),
            evaluate: vi.fn(),
            url: () => "http://router.local"
        };
        mocks.page.url.mockReturnValue("https://external.example");
        mocks.page.frames.mockReturnValue([frame]);
        const service = createService({ tokenProvider });
        const session = await service.create({
            ownerId: "user-id",
            routerName: "Router principal",
            routerIp: "router.local",
            routerPassword: "secret",
            clientType: "desktop"
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(frame.evaluateHandle).not.toHaveBeenCalled();
        await service.close({ sessionId: session.id });
    });

    it("never sends the password to a foreign iframe", async () => {
        const routerFrame = {
            evaluateHandle: vi.fn().mockResolvedValue(submissionResult(true)),
            evaluate: vi.fn(),
            url: () => "http://router.local/login"
        };
        const foreignFrame = {
            evaluateHandle: vi.fn(),
            evaluate: vi.fn(),
            url: () => "https://external.example/frame"
        };
        mocks.page.frames.mockReturnValue([routerFrame, foreignFrame]);
        const service = createService({ tokenProvider });
        const session = await service.create({
            ownerId: "user-id",
            routerName: "Router",
            routerIp: "router.local",
            routerPassword: "secret"
        });
        await vi.waitFor(() => expect(routerFrame.evaluateHandle).toHaveBeenCalled());
        expect(foreignFrame.evaluateHandle).not.toHaveBeenCalled();
        await service.close({ sessionId: session.id });
    });

    it("waits for the password field without consuming failed evaluation attempts", async () => {
        const frame = {
            evaluateHandle: vi.fn().mockResolvedValue(submissionResult(false)),
            evaluate: vi.fn(),
            url: () => "http://router.local"
        };
        mocks.page.frames.mockReturnValue([frame]);
        const service = createService({ tokenProvider });
        const session = await service.create({
            ownerId: "user-id",
            routerName: "Router",
            routerIp: "router.local",
            routerPassword: "secret"
        });
        await vi.waitFor(() => expect(frame.evaluateHandle.mock.calls.length).toBeGreaterThan(4), { timeout: 3000 });
        expect(logger.error).not.toHaveBeenCalled();
        frame.evaluateHandle.mockResolvedValue(submissionResult(true));
        await vi.waitFor(() =>
            expect(frame.evaluateHandle).toHaveBeenLastCalledWith(
                expect.any(Function),
                expect.objectContaining({ password: "secret" })
            )
        );
        await service.close({ sessionId: session.id });
        const calls = frame.evaluateHandle.mock.calls.length;
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(frame.evaluateHandle).toHaveBeenCalledTimes(calls);
    });

    it("stops and logs autofill after four consecutive frame evaluation failures", async () => {
        const cause = new Error("Execution context destroyed");
        const frame = {
            evaluateHandle: vi.fn().mockRejectedValue(cause),
            evaluate: vi.fn(),
            url: () => "http://router.local"
        };
        mocks.page.frames.mockReturnValue([frame]);
        const service = createService({ tokenProvider });
        const session = await service.create({
            ownerId: "user-id",
            routerName: "Router",
            routerIp: "router.local",
            routerPassword: "secret"
        });
        await vi.waitFor(() => expect(frame.evaluateHandle).toHaveBeenCalledTimes(4), { timeout: 2000 });
        expect(logger.error).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                event: "router.session.autofill_failed",
                error: expect.objectContaining({ cause: [cause] }),
                redact: ["secret"]
            })
        );
        await service.close({ sessionId: session.id });
    });

    it("waits for a pending creation during shutdown and prevents later creations", async () => {
        const directory = Promise.withResolvers<string>();
        mocks.mkdtemp.mockReturnValue(directory.promise);
        const service = createService({ tokenProvider });
        const creating = service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        const failed = expect(creating).rejects.toMatchObject({ code: "ROUTER_SESSION_FAILED" });
        await vi.waitFor(() => expect(mocks.mkdtemp).toHaveBeenCalledOnce());
        let closed = false;
        const closing = service.closeAll().then(() => {
            closed = true;
        });
        await Promise.resolve();
        expect(closed).toBe(false);
        directory.resolve("/tmp/pending-session");
        await failed;
        await closing;
        expect(service.activeSessionCount).toBe(0);
        expect(mocks.launch).not.toHaveBeenCalled();
        expect(mocks.rm).toHaveBeenCalledWith("/tmp/pending-session", { recursive: true, force: true });
        await expect(
            service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" })
        ).rejects.toMatchObject({ status: 503 });
    });

    it("retries unfinished cleanup before enforcing the active user limit", async () => {
        const params = { ownerId: "user-id", routerName: "Router", routerIp: "router.local" };
        const service = createService({ tokenProvider });
        mocks.launch.mockRejectedValueOnce(new Error("Chromium failed to start"));
        mocks.rm.mockRejectedValueOnce(new Error("Profile could not be removed"));

        await expect(service.create(params)).rejects.toMatchObject({ code: "ROUTER_SESSION_FAILED" });
        const session = await service.create(params);
        expect(mocks.rm).toHaveBeenCalledTimes(2);
        await service.close({ sessionId: session.id });
    });

    it("disposes status subscriptions when the panel session closes", async () => {
        const service = createService({ tokenProvider });
        const { id: sessionId, url } = await service.create({
            ownerId: "user-id",
            routerName: "Router",
            routerIp: "router.local"
        });
        const token = getViewerToken(url);
        const onClose = vi.fn();
        const removedOnClose = vi.fn();
        service.subscribe({ sessionId, token, listener: vi.fn(), onClose });
        const unsubscribe = service.subscribe({ sessionId, token, listener: vi.fn(), onClose: removedOnClose });
        unsubscribe();

        await service.close({ sessionId });

        expect(onClose).toHaveBeenCalledOnce();
        expect(removedOnClose).not.toHaveBeenCalled();
    });

    it("reuses display and port only after the previous session has closed", async () => {
        const service = createService({ tokenProvider });
        const first = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        await service.close({ sessionId: first.id });
        const second = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        const displays = mocks.spawn.mock.calls.filter(([command]) => command === "Xvfb").map(([, args]) => args[0]);
        expect(displays).toEqual([":100", ":100"]);
        await service.close({ sessionId: second.id });
    });

    it("preserves a failed cleanup for retry and still stops the other processes", async () => {
        const service = createService({ tokenProvider });
        const session = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        mocks.browser.close.mockRejectedValueOnce(new Error("Browser unavailable"));
        await expect(service.close({ sessionId: session.id })).rejects.toMatchObject({ code: "ROUTER_SESSION_FAILED" });
        expect(service.activeSessionCount).toBe(1);
        for (const result of mocks.spawn.mock.results) {
            expect(result.value.kill).toHaveBeenCalledOnce();
        }
        expect(mocks.rm).not.toHaveBeenCalled();
        await service.close({ sessionId: session.id });
        expect(service.activeSessionCount).toBe(0);
    });

    it("forces browser termination when graceful cleanup fails", async () => {
        const browserProcess = createChildProcess();
        mocks.browser.process.mockReturnValue(browserProcess);
        mocks.browser.close.mockRejectedValue(new Error("Protocol closed"));
        const service = createService({ tokenProvider });
        const session = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        await service.close({ sessionId: session.id });
        expect(browserProcess.kill).toHaveBeenCalledWith("SIGKILL");
        expect(service.activeSessionCount).toBe(0);
        expect(logger.warn).toHaveBeenCalledOnce();
    });

    it("captures process diagnostics and closes a session after a process exits", async () => {
        const service = createService({ tokenProvider });
        await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        const process = mocks.spawn.mock.results[1].value;
        process.stderr.emit("data", "VNC diagnostic");
        process.exitCode = 1;
        process.emit("exit", 1, null);
        await vi.waitFor(() => expect(service.activeSessionCount).toBe(0));
        expect(logger.error).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                event: "router.session.process_failed",
                error: expect.objectContaining({ message: expect.stringContaining("VNC diagnostic") })
            })
        );
    });

    it("reports loading for requests triggered by back navigation", async () => {
        const events = new EventEmitter();
        mocks.page.on.mockImplementation((event, listener) => events.on(event, listener));
        const service = createService({ tokenProvider });
        const session = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        const listener = vi.fn();
        service.subscribe({ sessionId: session.id, token: getViewerToken(session.url), listener });
        mocks.page.url.mockReturnValue("http://router.local/child");
        mocks.page.goBack.mockImplementation(async () => {
            events.emit("request", { resourceType: () => "document" });
        });
        await service.navigate({ sessionId: session.id, ownerId: "user-id", action: "back" });
        expect(listener.mock.calls).toEqual([[{ loading: false }], [{ loading: true }]]);
        await service.close({ sessionId: session.id });
    });

    it("retains startup diagnostics when the display process exits before readiness", async () => {
        mocks.spawn.mockImplementationOnce(() => {
            const process = createChildProcess();
            queueMicrotask(() => {
                process.stderr.emit("data", "Display already in use");
                process.exitCode = 1;
                process.emit("exit", 1, null);
            });
            return process;
        });
        const service = createService({ tokenProvider });
        await expect(
            service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" })
        ).rejects.toMatchObject({
            code: "ROUTER_SESSION_FAILED",
            cause: expect.objectContaining({ message: expect.stringContaining("Display already in use") })
        });
        expect(service.activeSessionCount).toBe(0);
        expect(logger.error).toHaveBeenCalledOnce();
        expect(mocks.launch).not.toHaveBeenCalled();
        expect(mocks.rm).toHaveBeenCalledOnce();
    });

    it("does not wait indefinitely for graceful browser shutdown", async () => {
        vi.useFakeTimers();
        const browserProcess = createChildProcess();
        mocks.browser.process.mockReturnValue(browserProcess);
        mocks.browser.close.mockReturnValue(new Promise(() => {}));
        const service = createService({ tokenProvider });
        const session = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        const closing = service.close({ sessionId: session.id });
        await vi.advanceTimersByTimeAsync(5000);
        await closing;
        expect(browserProcess.kill).toHaveBeenCalledWith("SIGKILL");
        expect(service.activeSessionCount).toBe(0);
        expect(logger.warn).toHaveBeenCalledOnce();
    });

    it("should navigate an active browser session", async () => {
        const service = createService({ tokenProvider });
        const session = await service.create({
            ownerId: "user-id",
            routerName: "Router principal",
            routerIp: "router.local",
            language: "es-ES",
            clientType: "desktop"
        });
        mocks.page.url.mockReturnValue("http://router.local/child");
        await service.navigate({ sessionId: session.id, ownerId: "user-id", action: "back" });
        await service.navigate({ sessionId: session.id, ownerId: "user-id", action: "reload" });
        expect(mocks.page.goBack).toHaveBeenCalledWith({ waitUntil: "domcontentloaded", timeout: 30_000 });
        expect(mocks.page.reload).toHaveBeenCalledWith({ waitUntil: "domcontentloaded", timeout: 30_000 });
        await service.close({ sessionId: session.id });
    });

    it("should not navigate back from the initial router route", async () => {
        const service = createService({ tokenProvider });
        const session = await service.create({
            ownerId: "user-id",
            routerName: "Router principal",
            routerIp: "router.local",
            clientType: "desktop"
        });
        await service.navigate({ sessionId: session.id, ownerId: "user-id", action: "back" });
        expect(mocks.page.goBack).not.toHaveBeenCalled();
        await service.close({ sessionId: session.id });
    });

    it("should reject navigation for a missing browser session", async () => {
        const service = createService({ tokenProvider });
        await expect(
            service.navigate({ sessionId: "missing", ownerId: "user-id", action: "back" })
        ).rejects.toMatchObject({
            code: "ROUTER_SESSION_NOT_FOUND",
            status: 404
        });
    });

    it("should reject an action from a different session owner", async () => {
        const service = createService({ tokenProvider });
        const session = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        await expect(
            service.navigate({ sessionId: session.id, ownerId: "other-user-id", action: "back" })
        ).rejects.toMatchObject({
            code: "ROUTER_SESSION_NOT_FOUND",
            status: 404
        });
        expect(logger.warn).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "authorization.denied",
                context: `User: other-user-id\nSession: ${session.id}`
            })
        );
        await expect(service.close({ sessionId: session.id, ownerId: "other-user-id" })).rejects.toMatchObject({
            code: "ROUTER_SESSION_NOT_FOUND"
        });
        expect(logger.warn).toHaveBeenCalledTimes(2);
        await service.close({ sessionId: session.id });
    });

    it("should translate profile creation errors", async () => {
        const cause = new Error("No space left on device");
        mocks.mkdtemp.mockRejectedValue(cause);
        const service = createService({ tokenProvider });
        await expect(
            service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" })
        ).rejects.toMatchObject({
            code: "ROUTER_SESSION_FAILED",
            status: 500,
            cause
        });
        expect(logger.error).toHaveBeenCalledOnce();
        expect(logger.error).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "router.session.operation_failed",
                error: cause
            })
        );
    });

    it("should replace an owner's active session", async () => {
        const service = createService({ tokenProvider });
        const firstSession = await service.create({
            ownerId: "user-id",
            routerName: "Router",
            routerIp: "router.local"
        });
        const secondSession = await service.create({
            ownerId: "user-id",
            routerName: "Router",
            routerIp: "router.local"
        });
        expect(logger.info).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "router.session.closed",
                context: expect.stringContaining("Reason: replaced\nLifetime:")
            })
        );
        expect(secondSession.id).not.toBe(firstSession.id);
        expect(mocks.launch).toHaveBeenCalledTimes(2);
        await expect(service.openVncSocket({ sessionId: firstSession.id, token: "token" })).rejects.toMatchObject({
            code: "ROUTER_SESSION_INVALID",
            status: 401
        });
        await service.close({ sessionId: secondSession.id });
    });

    it("should reject a new owner when the active user capacity is reached", async () => {
        const service = createService({ tokenProvider });
        const session = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        await expect(
            service.create({
                ownerId: "other-user-id",
                routerName: "Other router",
                routerIp: "router.local"
            })
        ).rejects.toMatchObject({
            code: "ROUTER_SESSION_CAPACITY_REACHED",
            status: 429
        });
        expect(logger.info).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "router.session.capacity_reached",
                context: "User: other-user-id\nLimit: 1"
            })
        );
        await service.close({ sessionId: session.id });
    });

    it("should close a session after ten inactive minutes", async () => {
        vi.useFakeTimers();
        const service = createService({ tokenProvider });
        const session = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        await vi.advanceTimersByTimeAsync(600_000);
        expect(logger.info).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "router.session.closed",
                context: expect.stringContaining("Reason: expired\nLifetime:")
            })
        );
        await expect(service.openVncSocket({ sessionId: session.id, token: "token" })).rejects.toMatchObject({
            code: "ROUTER_SESSION_INVALID",
            status: 401
        });
    });

    it("records a failed expiration once at the transformation", async () => {
        vi.useFakeTimers();
        const service = createService({ tokenProvider });
        await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        const cause = new Error("cleanup failed");
        mocks.rm.mockRejectedValue(cause);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(logger.error).toHaveBeenCalledOnce();
        expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ error: cause }));
    });

    it("should renew the inactivity timeout when the session is used", async () => {
        vi.useFakeTimers();
        const service = createService({ tokenProvider });
        const session = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        await vi.advanceTimersByTimeAsync(599_999);
        service.refresh({ sessionId: session.id });
        await vi.advanceTimersByTimeAsync(599_999);
        expect(mocks.browser.close).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await Promise.resolve();
        expect(mocks.browser.close).toHaveBeenCalledTimes(1);
    });

    it("closes connected VNC sockets when their session closes", async () => {
        const service = createService({ tokenProvider });
        const session = await service.create({ ownerId: "user-id", routerName: "Router", routerIp: "router.local" });
        const socket = await service.openVncSocket({ sessionId: session.id, token: getViewerToken(session.url) });
        const onError = vi.fn();
        socket.on("error", onError);
        await service.close({ sessionId: session.id });
        expect(socket.destroy).toHaveBeenCalledOnce();
        expect(onError).not.toHaveBeenCalled();
    });

    it("should limit VNC connections for a browser session", async () => {
        const service = createService({ tokenProvider });
        const session = await service.create({
            ownerId: "user-id",
            routerName: "Router",
            routerIp: "router.local",
            clientType: "desktop"
        });
        const token = getViewerToken(session.url);
        const firstSocket = await service.openVncSocket({ sessionId: session.id, token });
        await expect(service.openVncSocket({ sessionId: session.id, token })).rejects.toMatchObject({
            code: "ROUTER_SESSION_CONNECTION_CAPACITY_REACHED",
            status: 429
        });
        expect(logger.info).toHaveBeenCalledWith(
            expect.objectContaining({
                event: "router.vnc.capacity_reached",
                context: `User: user-id\nSession: ${session.id}\nRouter: Router\nLimit: 1`
            })
        );
        firstSocket.destroy();
        await expect(service.openVncSocket({ sessionId: session.id, token })).resolves.toBeInstanceOf(EventEmitter);
        await service.close({ sessionId: session.id });
    });
});

function createService({
    tokenProvider
}: {
    tokenProvider: TokenProvider<RouterSessionTokenPayload>;
}): DefaultRouterSessionService {
    return new DefaultRouterSessionService({ tokenProvider, onSessionCreated: () => {}, onSessionClosed: () => {} });
}

function getViewerToken(url: string): string {
    const viewerUrl = new URL(url);
    const path = viewerUrl.searchParams.get("path");
    if (!path) {
        throw new Error("Viewer URL does not contain a VNC path");
    }

    const token = new URL(path, viewerUrl.origin).searchParams.get("token");
    if (!token) {
        throw new Error("VNC path does not contain a token");
    }

    return token;
}

function createChildProcess(): RouterSessionTestChildProcess {
    const childProcess: RouterSessionTestChildProcess = Object.assign(new EventEmitter(), {
        kill: vi.fn(),
        exitCode: null,
        signalCode: null,
        stderr: Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
    });
    childProcess.kill.mockImplementation(() => {
        childProcess.signalCode = "SIGKILL";
        queueMicrotask(() => childProcess.emit("close"));
        return true;
    });
    queueMicrotask(() => childProcess.emit("spawn"));
    return childProcess;
}

function createVncSocket(): RouterSessionTestSocket {
    const socket: RouterSessionTestSocket = Object.assign(new EventEmitter(), { destroy: vi.fn() });
    socket.destroy.mockImplementation(() => socket.emit("close"));
    queueMicrotask(() => socket.emit("connect"));
    return socket;
}

function submissionResult(matched: boolean) {
    return { asElement: () => null, jsonValue: () => matched, dispose: vi.fn() };
}
