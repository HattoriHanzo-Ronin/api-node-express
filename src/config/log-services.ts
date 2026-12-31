const LOG_SERVICES = Object.freeze({
    mainApi: "main-api",
    apiSpring: "api-spring",
    thumbnailGenerator: "thumbnail-generator",
    routerCpanelService: "router-cpanel-service"
} as const);

const LOG_LEVELS = Object.freeze({ debug: "debug", info: "info", warn: "warn", error: "error" } as const);

const LOG_PAGE_SIZE = 10;

export { LOG_LEVELS, LOG_SERVICES, LOG_PAGE_SIZE };
