import type { RequestHandler } from "express";
import type RouterSessionService from "../../services/router-session-service.js";
import type {
    CreateRouterSessionParams,
    RouterSessionResponse,
    CloseRouterSessionParams,
    NavigateRouterSessionParams,
    OpenRouterSessionVncSocketParams
} from "./router-session-service.js";

export type CloseRouterSessionBody = Required<Pick<CloseRouterSessionParams, "ownerId">>;

export type NavigateRouterSessionBody = Omit<NavigateRouterSessionParams, "sessionId">;

export type RouterSessionViewerQuery = Pick<OpenRouterSessionVncSocketParams, "token">;

export type RouterSessionControllerDependencies = { routerSessionService: RouterSessionService<unknown> };

export type CreateRouterSessionHandler = RequestHandler<never, RouterSessionResponse, CreateRouterSessionParams>;

export type DeleteRouterSessionHandler = RequestHandler<{ sessionId: string }, void, CloseRouterSessionBody>;

export type NavigateRouterSessionHandler = RequestHandler<{ sessionId: string }, void, NavigateRouterSessionBody>;

export type StreamRouterSessionStatusHandler = RequestHandler<
    { sessionId: string },
    void,
    never,
    RouterSessionViewerQuery
>;

export type MarkRouterSessionInteractionHandler = StreamRouterSessionStatusHandler;
