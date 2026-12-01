import type {
    CloseRouterCpanelParams,
    CreateRouterCpanelParams,
    NavigateRouterCpanelParams,
    RouterCpanelSession
} from "../../../types/utils/router-cpanel.js";

/**
 * Router control panel service client contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface RouterCpanel {
    /**
     * Creates a router control panel session
     *
     * @param params.ownerId Authenticated user identifier
     * @param params.routerName Router display name
     * @param params.routerIp Router control panel IP address
     * @param params.routerPassword Router control panel password
     * @param params.language Viewer language
     * @param params.clientType Viewer client type
     * @param params.theme Viewer theme
     * @returns Router control panel session
     */
    create(params: CreateRouterCpanelParams): Promise<RouterCpanelSession>;

    /**
     * Navigates a router control panel session
     *
     * @param params.sessionId Router control panel session identifier
     * @param params.ownerId Authenticated user identifier
     * @param params.action Browser navigation action
     */
    navigate(params: NavigateRouterCpanelParams): Promise<void>;

    /**
     * Deletes a router control panel session
     *
     * @param params.sessionId Router control panel session identifier
     * @param params.ownerId Authenticated user identifier
     */
    close(params: CloseRouterCpanelParams): Promise<void>;
}
