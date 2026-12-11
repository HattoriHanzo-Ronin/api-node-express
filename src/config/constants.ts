const DEVICE_TYPE = Object.freeze({ client: "CLIENT", router: "ROUTER", server: "SERVER" } as const);
const CONNECTION_TYPE = Object.freeze({ wan: "WAN", lan: "LAN", wifi: "WIFI" } as const);
const USER_ROLE = Object.freeze({ admin: "ADMIN", ftp: "FTP", net: "NET" } as const);
const FILE_TYPE = Object.freeze({ dir: "DIR", file: "FILE" } as const);
const FTP_TRANSFER_TYPE = Object.freeze({ upload: "UPLOAD", download: "DOWNLOAD" } as const);
const FTP_OPERATION_TYPE = Object.freeze({
    upload: "UPLOAD",
    copy: "COPY",
    move: "MOVE",
    delete: "DELETE",
    list: "LIST",
    mkdir: "MKDIR",
    rename: "RENAME"
} as const);
const FTP_OPERATION_STATUS = Object.freeze({
    queued: "QUEUED",
    pending: "PENDING",
    rollingBack: "ROLLING_BACK",
    completed: "COMPLETED",
    failed: "FAILED",
    cancelled: "CANCELLED"
} as const);
const FTP_OPERATION_ITEM_STATUS = Object.freeze({
    pending: "PENDING",
    applying: "APPLYING",
    applied: "APPLIED",
    restoring: "RESTORING",
    restored: "RESTORED"
} as const);

const DEVICE_OPERATION_TYPE = Object.freeze({
    create: "CREATE",
    update: "UPDATE",
    delete: "DELETE",
    whitelistCreate: "WHITELIST_CREATE",
    whitelistDelete: "WHITELIST_DELETE"
} as const);
const DEVICE_OPERATION_STATUS = Object.freeze({
    pending: "PENDING",
    inProgress: "IN_PROGRESS",
    completed: "COMPLETED",
    rollingBack: "ROLLING_BACK",
    rolledBack: "ROLLED_BACK",
    failed: "FAILED"
} as const);
const ACTIVE_DEVICE_OPERATION_STATUSES = Object.freeze([
    DEVICE_OPERATION_STATUS.pending,
    DEVICE_OPERATION_STATUS.inProgress,
    DEVICE_OPERATION_STATUS.rollingBack
] as const);
const DEVICE_OPERATION_ITEM_ACTION = Object.freeze({ add: "ADD", delete: "DEL" } as const);
const DEVICE_OPERATION_ITEM_STATUS = Object.freeze({
    pending: "PENDING",
    inProgress: "IN_PROGRESS",
    completed: "COMPLETED",
    rollingBack: "ROLLING_BACK",
    rolledBack: "ROLLED_BACK",
    failed: "FAILED"
} as const);

const OPERATION_VERSION = Object.freeze({
    deviceOperations: "device_operations",
    ftpOperations: "ftp_operations",
    failedDeviceOperations: "failed_device_operations"
} as const);

const SOCKET_ENTITY = Object.freeze({
    devices: "devices",
    whitelist: "whitelist",
    users: "users",
    ftp: "ftp",
    logs: "logs",
    ...OPERATION_VERSION
} as const);
const ROUTER_CPANEL_ACTION = Object.freeze({ back: "back", reload: "reload" } as const);
const ROUTER_CPANEL_CLIENT_TYPE = Object.freeze({ desktop: "desktop", mobile: "mobile" } as const);
const ROUTER_CPANEL_THEME = Object.freeze({ dark: "dark", light: "light" } as const);

export {
    FILE_TYPE,
    FTP_TRANSFER_TYPE,
    FTP_OPERATION_TYPE,
    FTP_OPERATION_STATUS,
    FTP_OPERATION_ITEM_STATUS,
    CONNECTION_TYPE,
    DEVICE_TYPE,
    DEVICE_OPERATION_TYPE,
    DEVICE_OPERATION_STATUS,
    ACTIVE_DEVICE_OPERATION_STATUSES,
    DEVICE_OPERATION_ITEM_ACTION,
    DEVICE_OPERATION_ITEM_STATUS,
    SOCKET_ENTITY,
    OPERATION_VERSION,
    USER_ROLE,
    ROUTER_CPANEL_ACTION,
    ROUTER_CPANEL_CLIENT_TYPE,
    ROUTER_CPANEL_THEME
};
