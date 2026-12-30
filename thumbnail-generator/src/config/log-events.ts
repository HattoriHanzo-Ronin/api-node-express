const LOG_EVENT = Object.freeze({
    loggerWriteFailed: "logger.write.failed",
    loggerCleanupFailed: "logger.cleanup.failed",
    serviceStarted: "service.started",
    httpRequestFailed: "http.request.failed",
    thumbnailGenerationFailed: "thumbnail.generation.failed",
    thumbnailGenerationTimeout: "thumbnail.generation.timeout",
    thumbnailBatchStarted: "thumbnail.batch.started",
    thumbnailBatchCompleted: "thumbnail.batch.completed",
    thumbnailBatchCancelled: "thumbnail.batch.cancelled",
    thumbnailBatchFailed: "thumbnail.batch.failed",
    thumbnailBatchExpired: "thumbnail.batch.expired",
    thumbnailSchedulerFailed: "thumbnail.scheduler.failed",
    thumbnailSchedulerResourcesUnavailable: "thumbnail.scheduler.resources_unavailable"
} as const);

export default LOG_EVENT;
