import type { DeviceId, RouterIdParams } from "../types/devices/devices-model.js";
import type { RouterCpanelSession } from "../types/utils/router-cpanel.js";
import type { ChangeWhitelistParams } from "../types/whitelist/whitelist-facade.js";
import type {
    CloseDeviceRouterCpanelParams,
    CreateDeviceParams,
    CreateDeviceRouterCpanelParams,
    Device,
    DevicesByRouterResponse,
    DevicesResponse,
    NavigateDeviceRouterCpanelParams,
    UpdateDeviceFacadeParams
} from "../types/devices/devices-facade.js";

/**
 * Devices facade contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface DevicesFacade {
    /**
     * Returns all devices
     *
     * @returns Devices and version
     */
    getAll(): Promise<DevicesResponse>;

    /**
     * Returns a device by identifier
     *
     * @param params.id Device identifier
     * @returns Device
     */
    getById(params: DeviceId): Promise<Device>;

    /**
     * Returns devices allowed on a router
     *
     * @param params.routerId Router identifier
     * @returns Devices and versions
     */
    getAllowedDevices(params: RouterIdParams): Promise<DevicesByRouterResponse>;

    /**
     * Returns devices not allowed on a router
     *
     * @param params.routerId Router identifier
     * @returns Devices and versions
     */
    getNotAllowedDevices(params: RouterIdParams): Promise<DevicesByRouterResponse>;

    /**
     * Applies and records a device whitelist change
     *
     * @param params.routerId Router identifier
     * @param params.allowedDevice Device and connection to update
     * @param params.add Whether to add the connection to the whitelist
     * @param [params.onPrepared] Receives the persisted operation identifier
     * @returns Whether the whitelist changed
     */
    changeWhitelist(params: ChangeWhitelistParams): Promise<boolean>;

    /**
     * Creates a router control panel session
     *
     * @param params.authUser Authenticated user
     * @param params.routerId Router identifier
     * @param params.language Viewer language
     * @param params.clientType Viewer client type
     * @param params.theme Viewer theme
     * @returns Router control panel session
     */
    createRouterCpanel(params: CreateDeviceRouterCpanelParams): Promise<RouterCpanelSession>;

    /**
     * Navigates a router control panel session
     *
     * @param params.authUser Authenticated user
     * @param params.sessionId Session identifier
     * @param params.action Navigation action
     */
    navigateRouterCpanel(params: NavigateDeviceRouterCpanelParams): Promise<void>;

    /**
     * Closes a router control panel session
     *
     * @param params.authUser Authenticated user
     * @param params.sessionId Session identifier
     */
    closeRouterCpanel(params: CloseDeviceRouterCpanelParams): Promise<void>;

    /**
     * Creates a device
     *
     * @param params.device Device data
     * @returns Created device
     */
    create(params: CreateDeviceParams): Promise<Device>;

    /**
     * Updates a device
     *
     * @param params.data Device data
     * @returns Updated device
     */
    update(params: UpdateDeviceFacadeParams): Promise<Device>;

    /**
     * Deletes a device
     *
     * @param params.id Device identifier
     * @returns Device identifier
     */
    delete(params: DeviceId): Promise<DeviceId>;
}
