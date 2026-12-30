import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import createApp from "./app.js";
import Logger from "./utils/logger/logger.js";
import LOG_EVENT from "./config/log-events.js";

import PostgresClient from "./utils/connection/postgres/postgres-client.js";
import PostgresErrors from "./utils/error/postgres/postgres-errors.js";

import FtpController from "./controllers/ftp-controller.js";
import DefaultFtpService from "./services/impl/default-ftp-service.js";
import FtpPooledConnectionManager from "./utils/connection/ftp/manager/impl/ftp-pooled-connection-manager.js";
import DefaultFtpMapper from "./mappers/impl/default-ftp-mapper.js";
import DefaultFtpFacade from "./facades/impl/default-ftp-facade.js";
import DefaultFtpOperationsModel from "./models/impl/postgres/ftp-operations/default-ftp-operations-model.js";
import DefaultFtpOperationItemsModel from "./models/impl/postgres/ftp-operations/default-ftp-operation-items-model.js";
import DefaultFtpOperationsService from "./services/impl/default-ftp-operations-service.js";
import DefaultFtpOperationItemsService from "./services/impl/default-ftp-operation-items-service.js";
import DefaultFtpOperationsMapper from "./mappers/impl/default-ftp-operations-mapper.js";
import DefaultFtpOperationsFacade from "./facades/impl/default-ftp-operations-facade.js";
import MemoryCache from "./utils/cache/impl/memory-cache.js";
import DirectoryCache from "./utils/cache/impl/directory-cache.js";
import DefaultDataVersionsModel from "./models/impl/postgres/data-versions/default-data-versions-model.js";
import DefaultDataVersionsService from "./services/impl/default-data-versions-service.js";
import DefaultDataVersionsMapper from "./mappers/impl/default-data-versions-mapper.js";
import DefaultDataVersionsFacade from "./facades/impl/default-data-versions-facade.js";

import DefaultConnectionsModel from "./models/impl/postgres/connections/default-connections-model.js";
import DefaultConnectionsService from "./services/impl/default-connections-service.js";
import DefaultConnectionsMapper from "./mappers/impl/default-connections-mapper.js";
import DefaultConnectionsFacade from "./facades/impl/default-connections-facade.js";
import DefaultDevicesModel from "./models/impl/postgres/devices/default-devices-model.js";
import DefaultDevicesService from "./services/impl/default-devices-service.js";
import DefaultDevicesMapper from "./mappers/impl/default-devices-mapper.js";
import DefaultDevicesFacade from "./facades/impl/default-devices-facade.js";
import DefaultDeviceOperationsModel from "./models/impl/postgres/device-operations/default-device-operations-model.js";
import DefaultDeviceOperationItemsModel from "./models/impl/postgres/device-operations/default-device-operation-items-model.js";
import DefaultDeviceOperationsService from "./services/impl/default-device-operations-service.js";
import DefaultDeviceOperationItemsService from "./services/impl/default-device-operation-items-service.js";
import DefaultDeviceOperationsMapper from "./mappers/impl/default-device-operations-mapper.js";
import DefaultDeviceOperationsFacade from "./facades/impl/default-device-operations-facade.js";
import DevicesController from "./controllers/devices-controller.js";
import OperationsController from "./controllers/operations-controller.js";
import DefaultOperationsFacade from "./facades/impl/default-operations-facade.js";
import LogsController from "./controllers/logs-controller.js";
import DefaultLogsFacade from "./facades/impl/default-logs-facade.js";
import DefaultLogsService from "./services/impl/default-logs-service.js";
import RouterAutomation from "./utils/devices-routers/automation/impl/router-automation-manager.js";
import RouterCpanelClient from "./utils/devices-routers/cpanel/impl/router-cpanel-client.js";
import DefaultWhitelistModel from "./models/impl/postgres/whitelist/default-whitelist-model.js";
import DefaultWhitelistService from "./services/impl/default-whitelist-service.js";
import DefaultWhitelistFacade from "./facades/impl/default-whitelist-facade.js";
import WhitelistController from "./controllers/whitelist-controller.js";

import DefaultUserRolesModel from "./models/impl/postgres/user-roles/default-user-roles-model.js";
import DefaultUserRolesService from "./services/impl/default-user-roles-service.js";
import DefaultUserRolesMapper from "./mappers/impl/default-user-roles-mapper.js";
import DefaultUserRolesFacade from "./facades/impl/default-user-roles-facade.js";
import DefaultUsersModel from "./models/impl/postgres/users/default-users-model.js";
import DefaultUsersMapper from "./mappers/impl/default-users-mapper.js";
import DefaultUsersService from "./services/impl/default-users-service.js";
import DefaultUsersFacade from "./facades/impl/default-users-facade.js";
import UsersController from "./controllers/users-controller.js";
import DefaultRefreshTokensModel from "./models/impl/postgres/refresh-tokens/default-refresh-tokens-model.js";
import DefaultRefreshTokensService from "./services/impl/default-refresh-tokens-service.js";
import DefaultAuthFacade from "./facades/impl/default-auth-facade.js";
import AuthController from "./controllers/auth-controller.js";
import ENV from "./config/environment.js";
import SECRETS from "./config/secrets.js";
import JwtProvider from "./utils/token-providers/impl/jwt-token-provider.js";
import DefaultSocketSessionsService from "./services/impl/default-socket-sessions-service.js";
import SocketSessionsController from "./controllers/socket-sessions-controller.js";
import DefaultSocketSessionsFacade from "./facades/impl/default-socket-sessions-facade.js";
import WebSocketEventsGateway from "./utils/gateways/impl/socket-events-gateway.js";
import SftpMonitorGateway from "./utils/gateways/impl/sftp-monitor-gateway.js";
import SftpMonitorSocket from "./utils/connection/sftp-monitor-socket.js";
import DefaultSftpMonitorService from "./services/impl/default-sftp-monitor-service.js";
import type { AuthAccessTokenPayload, AuthRefreshTokenPayload, VerifiedAccessToken } from "./types/auth/auth-facade.js";

const tx = PostgresClient.executeTx;
const { backgroundFailed, serviceStarted, sftpMonitorServerFailed } = LOG_EVENT;
const { jwtAccessTokenExpiresIn, jwtRefreshTokenExpiresIn, routerCpanelServiceUrl } = ENV;
const { jwtSecret, refreshJwtSecret } = SECRETS;
const {
    connections: connectionsEntityError,
    devices: devicesEntityError,
    deviceOperations: deviceOperationsEntityError,
    whitelist: whitelistEntityError,
    users: usersEntityError,
    refreshTokens: refreshTokensEntityError
} = PostgresErrors;

const dataVersionsService = new DefaultDataVersionsService({ dataVersionsModel: DefaultDataVersionsModel });
const dataVersionsFacade = new DefaultDataVersionsFacade({
    dataVersionsService,
    dataVersionsMapper: DefaultDataVersionsMapper
});

const socketSessionsService = new DefaultSocketSessionsService();
const socketSessionsFacade = new DefaultSocketSessionsFacade({ socketSessionsService });
const socketSessionsController = new SocketSessionsController({ socketSessionsFacade });

const memoryCache = new MemoryCache();
const directoryCache = new DirectoryCache();
const sftpMonitorService = new DefaultSftpMonitorService();
const ftpConnectionManager = new FtpPooledConnectionManager({
    sftpMonitorService,
    onPoolsReady: ({ ownerId }): Promise<void> => ftpFacade.recoverOperations({ ownerId })
});
const ftpService = new DefaultFtpService({ ftpConnectionManager, sftpMonitorService });
const ftpOperationsService = new DefaultFtpOperationsService({ ftpOperationsModel: DefaultFtpOperationsModel });
const ftpOperationItemsService = new DefaultFtpOperationItemsService({
    ftpOperationItemsModel: DefaultFtpOperationItemsModel
});
const ftpOperationsFacade = new DefaultFtpOperationsFacade({
    ftpOperationsService,
    ftpOperationItemsService,
    ftpOperationsMapper: DefaultFtpOperationsMapper
});
const ftpFacade = new DefaultFtpFacade({
    ftpService,
    ftpMapper: DefaultFtpMapper,
    memoryCache,
    directoryCache,
    socketSessionsFacade,
    ftpOperationsFacade,
    tx
});
const ftpController = new FtpController({ ftpFacade });

const connectionsService = new DefaultConnectionsService({
    connectionsModel: DefaultConnectionsModel,
    entityError: connectionsEntityError
});
const connectionsFacade = new DefaultConnectionsFacade({
    connectionsService,
    connectionsMapper: DefaultConnectionsMapper
});

const devicesService = new DefaultDevicesService({
    devicesModel: DefaultDevicesModel,
    entityError: devicesEntityError
});
const routerAutomation = RouterAutomation;
const devicesMapper = new DefaultDevicesMapper({ routerAutomation });
const routerCpanel = new RouterCpanelClient({ routerCpanelServiceUrl });
const deviceOperationsService = new DefaultDeviceOperationsService({
    deviceOperationsModel: DefaultDeviceOperationsModel,
    entityError: deviceOperationsEntityError
});
const deviceOperationItemsService = new DefaultDeviceOperationItemsService({
    deviceOperationItemsModel: DefaultDeviceOperationItemsModel
});
const deviceOperationsFacade = new DefaultDeviceOperationsFacade({
    deviceOperationsService,
    deviceOperationItemsService,
    deviceOperationsMapper: DefaultDeviceOperationsMapper
});
const whitelistService = new DefaultWhitelistService({
    whitelistModel: DefaultWhitelistModel,
    entityError: whitelistEntityError
});
const devicesFacade = new DefaultDevicesFacade({
    devicesService,
    whitelistService,
    deviceOperationsFacade,
    dataVersionsFacade,
    devicesMapper,
    connectionsFacade,
    routerAutomation,
    routerCpanel,
    socketSessionsFacade,
    tx
});
const devicesController = new DevicesController({ devicesFacade });
const operationsFacade = new DefaultOperationsFacade({
    connectionsFacade,
    dataVersionsFacade,
    deviceOperationsFacade,
    ftpOperationsFacade,
    socketSessionsFacade,
    tx
});
const operationsController = new OperationsController({ operationsFacade });
const logsService = new DefaultLogsService({
    logDirectory: ENV.logDirectory,
    logServicesDirectory: ENV.logServicesDirectory
});
const logsFacade = new DefaultLogsFacade({ logsService, socketSessionsFacade });
const logsController = new LogsController({ logsFacade });

const whitelistFacade = new DefaultWhitelistFacade({ devicesFacade });
const whitelistController = new WhitelistController({ whitelistFacade });

const userRolesService = new DefaultUserRolesService({ userRolesModel: DefaultUserRolesModel });
const userRolesFacade = new DefaultUserRolesFacade({
    userRolesService,
    userRolesMapper: DefaultUserRolesMapper
});

const usersService = new DefaultUsersService({ usersModel: DefaultUsersModel, entityError: usersEntityError });
const usersFacade = new DefaultUsersFacade({
    usersService,
    dataVersionsFacade,
    userRolesFacade,
    usersMapper: DefaultUsersMapper,
    socketSessionsFacade,
    tx
});
const usersController = new UsersController({ usersFacade });

const refreshTokensService = new DefaultRefreshTokensService({
    refreshTokensModel: DefaultRefreshTokensModel,
    entityError: refreshTokensEntityError
});

const accessTokenProvider = new JwtProvider<AuthAccessTokenPayload, VerifiedAccessToken>({
    secret: jwtSecret,
    expiresIn: jwtAccessTokenExpiresIn
});
const refreshTokenProvider = new JwtProvider<AuthRefreshTokenPayload>({
    secret: refreshJwtSecret,
    expiresIn: jwtRefreshTokenExpiresIn
});
const socketGateway = new WebSocketEventsGateway({ socketSessionsFacade, accessTokenProvider });
const authFacade = new DefaultAuthFacade({
    usersFacade,
    refreshTokensService,
    accessTokenProvider,
    refreshTokenProvider,
    tx
});
const authController = new AuthController({ authFacade });

const app = createApp({
    ftpController,
    whitelistController,
    devicesController,
    operationsController,
    logsController,
    usersController,
    authController,
    socketSessionsController,
    accessTokenProvider
});
const server = createServer(app);
socketGateway.attach({ server });
const logger = Logger.getLogger({ name: "server" });
const sftpMonitorGateway = new SftpMonitorGateway({ sftpMonitorService });
const sftpMonitorServer = createNetServer();
const sftpMonitorSocket = new SftpMonitorSocket({ server: sftpMonitorServer, socketPath: ENV.sftpMonitorSocket });
sftpMonitorGateway.attach({ server: sftpMonitorServer });
try {
    await sftpMonitorSocket.listen();
} catch (error) {
    logger.error({
        event: sftpMonitorServerFailed,
        message: "Failed to start SFTP monitor server",
        context: `Socket: ${ENV.sftpMonitorSocket}`,
        error
    });
    throw error;
}

sftpMonitorServer.on("error", (error) => {
    logger.error({
        event: sftpMonitorServerFailed,
        message: "SFTP monitor server failed",
        context: `Socket: ${ENV.sftpMonitorSocket}`,
        error
    });
});
server.listen(ENV.port, () => {
    logger.info({ event: serviceStarted, message: "API started" });
    operationsFacade.startWatching();
    void devicesFacade.recoverOperations().catch((error: unknown) => {
        logger.error({
            event: backgroundFailed,
            message: "Device operation recovery could not start",
            error
        });
    });
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, async () => {
        logsFacade.stopWatching();
        operationsFacade.stopWatching();
        await ftpConnectionManager.closeAll();
        socketSessionsService.closeAll();
        socketGateway.close();
        sftpMonitorGateway.close();
        await sftpMonitorSocket.close();
        process.exit(0);
    });
}
