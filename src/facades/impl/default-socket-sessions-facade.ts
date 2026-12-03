import type { AuthUserParams } from "../../types/auth/auth-facade.js";
import type { WebSocket } from "ws";
import type SocketSessionsFacade from "../socket-sessions-facade.js";
import type {
    SocketSessionConnectionParams,
    SocketSessionId,
    SocketSessionNotification,
    SocketSessionOwnedParams
} from "../../types/socket-sessions/socket-sessions-service.js";
import type {
    SocketSessionFacadeSubscribeParams,
    SocketSessionsVersionsNotification
} from "../../types/socket-sessions/socket-sessions-facade.js";
import type { SocketSessionsFacadeDependencies } from "../../types/socket-sessions/default-socket-sessions-facade.js";
import API_ERROR from "../../config/errors.js";
import { SOCKET_ENTITY, USER_ROLE } from "../../config/constants.js";
import ApiError from "../../utils/error/api-error.js";
import Logger from "../../utils/logger/logger.js";
import LOG_EVENT from "../../config/log-events.js";

const { admin, ftp, net } = USER_ROLE;
const { devices, whitelist, users, ftp: ftpEntity } = SOCKET_ENTITY;
const { aclPermissionDenied } = API_ERROR;

/**
 * Coordinates WebSocket sessions and subscriptions
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultSocketSessionsFacade implements SocketSessionsFacade<WebSocket> {
    private static readonly LOGGER = Logger.getLogger(DefaultSocketSessionsFacade);
    private static readonly ENTITY_ROLES = Object.freeze({
        [devices]: net,
        [whitelist]: net,
        [users]: admin,
        [ftpEntity]: ftp
    });

    constructor(private readonly dependencies: SocketSessionsFacadeDependencies<WebSocket>) {}

    /**
     * Creates a socket session
     *
     * @param {AuthUserParams["authUser"]} params.authUser Authenticated user
     * @returns Socket session
     */
    create({ authUser }: AuthUserParams) {
        return this.dependencies.socketSessionsService.create({ authUser });
    }

    /**
     * Refreshes a socket session
     *
     * @param {SocketSessionOwnedParams["authUser"]} params.authUser Authenticated user
     * @param params.id Session identifier
     * @returns Socket session
     */
    refresh({ authUser, id }: SocketSessionOwnedParams) {
        return this.dependencies.socketSessionsService.refresh({ authUser, id });
    }

    /**
     * Subscribes a socket session to authorized entity changes
     *
     * @param {SocketSessionFacadeSubscribeParams<WebSocket>["authUser"]} params.authUser Authenticated user
     * @param params.entities Requested entities
     * @param params.id Session identifier
     * @param params.webSocket Socket connection
     */
    async subscribe({ authUser, entities, id, webSocket }: SocketSessionFacadeSubscribeParams<WebSocket>) {
        ApiError.handle([
            {
                condition: entities.some((entity) => {
                    return !authUser.roles.some((role) => role === DefaultSocketSessionsFacade.ENTITY_ROLES[entity]);
                }),
                execute: () => {
                    DefaultSocketSessionsFacade.LOGGER.warn({
                        event: LOG_EVENT.authorizationDenied,
                        message: "Authenticated user attempted a restricted socket subscription",
                        context: `User: ${authUser.id}\nEntities: ${entities.join(", ")}`
                    });
                },
                message: "No tiene permisos para suscribirse a una de las entidades solicitadas",
                status: 403,
                apiError: aclPermissionDenied
            }
        ]);
        await this.dependencies.socketSessionsService.connect({ authUser, id, webSocket });
        this.dependencies.socketSessionsService.subscribe({ id, webSocket, entities });
    }

    /**
     * Notifies subscribed sockets about an entity change
     *
     * @param params.versions Committed versions keyed by entity
     */
    notify(params: SocketSessionsVersionsNotification): void;

    /**
     * Notifies subscribed sockets with supplied event data
     *
     * @param params.entity Changed entity
     * @param params.data Event data
     * @param params.ownerId Owner identifier
     */
    notify(params: SocketSessionNotification): void;
    notify(params: SocketSessionsVersionsNotification | SocketSessionNotification): void {
        if ("versions" in params) {
            for (const entity of [devices, whitelist, users] as const) {
                const version = params.versions[entity];
                if (version !== undefined) {
                    this.dependencies.socketSessionsService.notify({ entity, data: { version } });
                }
            }

            return;
        }

        this.dependencies.socketSessionsService.notify(params);
    }

    /**
     * Disconnects a socket from its session
     *
     * @param params.id Session identifier
     * @param params.webSocket Socket connection
     */
    disconnect({ id, webSocket }: SocketSessionConnectionParams<WebSocket>) {
        this.dependencies.socketSessionsService.disconnect({ id, webSocket });
    }

    /**
     * Invalidates a socket session
     *
     * @param params.id Session identifier
     */
    invalidate({ id }: SocketSessionId) {
        this.dependencies.socketSessionsService.invalidate({ id });
    }

    /**
     * Closes a socket session
     *
     * @param {SocketSessionOwnedParams["authUser"]} params.authUser Authenticated user
     * @param params.id Session identifier
     */
    close({ authUser, id }: SocketSessionOwnedParams) {
        this.dependencies.socketSessionsService.close({ authUser, id });
    }

    /**
     * Closes every socket session
     */
    closeAll() {
        this.dependencies.socketSessionsService.closeAll();
    }
}
