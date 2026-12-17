import type SftpMonitorService from "../sftp-monitor-service.js";
import type {
    SftpMonitorError,
    SftpMonitorMessage,
    SftpMonitorReady,
    SftpMonitorSearch,
    SftpMonitorWait
} from "../../types/sftp-monitor/sftp-monitor-service.js";
import SftpErrors from "../../utils/error/sftp-errors.js";
import ApiError from "../../utils/error/api-error.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";
import ENV from "../../config/environment.js";

const { sftpMonitorEventWindow, sftpMonitorEventRetention, sftpMonitorMaxEvents } = ENV;

/**
 * Stores and correlates errors reported by the SFTP monitor
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultSftpMonitorService implements SftpMonitorService {
    private static readonly LOGGER = Logger.getLogger(DefaultSftpMonitorService);
    private ready = false;
    private readonly events = new Map<string, SftpMonitorError[]>();
    private readonly readiness = new Set<() => void>();
    private readonly listeners = new Set<() => void>();

    setReady({ ready }: SftpMonitorReady) {
        this.ready = ready;
        if (ready) {
            this.readiness.forEach((resolve) => resolve());
            this.readiness.clear();
        }
    }

    async waitUntilReady({ signal, wait = true }: SftpMonitorWait = {}) {
        signal?.throwIfAborted();
        if (this.ready) {
            return;
        }

        ApiError.handle([
            {
                condition: !wait,
                execute: () => {
                    throw SftpErrors.disconnected();
                }
            }
        ]);
        await new Promise<void>((resolve, reject) => {
            const onReady = () => {
                signal?.removeEventListener("abort", onAbort);
                resolve();
            };
            const onAbort = () => {
                this.readiness.delete(onReady);
                reject(signal?.reason);
            };
            this.readiness.add(onReady);
            signal?.addEventListener("abort", onAbort, { once: true });
        });
    }

    receive({ message }: SftpMonitorMessage) {
        let event: SftpMonitorError;
        try {
            event = JSON.parse(message);
        } catch (error) {
            DefaultSftpMonitorService.LOGGER.warn({
                event: LOG_EVENT.sftpMonitorMessageInvalid,
                message: "SFTP monitor sent invalid JSON",
                error
            });
            return;
        }

        this.prune();
        const events = this.events.get(event.userId) ?? [];
        events.push(event);
        this.events.set(event.userId, events);
        while ([...this.events.values()].reduce((count, entries) => count + entries.length, 0) > sftpMonitorMaxEvents) {
            const first = this.events.entries().next().value;
            if (!first) {
                break;
            }

            const [userId, entries] = first;
            entries.shift();
            if (!entries.length) {
                this.events.delete(userId);
            }
        }

        this.listeners.forEach((listener) => listener());
    }

    async consume(params: SftpMonitorSearch) {
        const deadline = params.timestamp + sftpMonitorEventWindow;
        const includeStorage = params.error === "EXDEV" && params.includeStorage;
        while (true) {
            this.prune();
            const events = this.events.get(params.userId);
            let index = -1;
            for (const [candidate, event] of events?.entries() ?? []) {
                if (!(Math.abs(event.timestamp - params.timestamp) <= sftpMonitorEventWindow)) {
                    continue;
                }

                const matches =
                    event.error === "EXDEV"
                        ? params.error === "EXDEV" &&
                          event.origin === params.origin &&
                          event.destination === params.destination
                        : params.error === "storage" || params.error === event.error;
                if (matches) {
                    index = candidate;
                    break;
                }

                if (includeStorage && index < 0 && event.error !== "EXDEV") {
                    index = candidate;
                }
            }

            if (events && index >= 0) {
                const [event] = events.splice(index, 1);
                if (!events.length) {
                    this.events.delete(params.userId);
                }

                return event;
            }

            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                return undefined;
            }

            await new Promise<void>((resolve) => {
                const wake = () => {
                    clearTimeout(timer);
                    this.listeners.delete(wake);
                    resolve();
                };
                const timer = setTimeout(wake, remaining);
                this.listeners.add(wake);
            });
        }
    }

    private prune(): void {
        const oldest = Date.now() - sftpMonitorEventRetention;
        for (const [userId, events] of this.events) {
            const retained = events.filter(({ timestamp }) => timestamp >= oldest);
            if (retained.length) {
                this.events.set(userId, retained);
            } else {
                this.events.delete(userId);
            }
        }
    }
}
