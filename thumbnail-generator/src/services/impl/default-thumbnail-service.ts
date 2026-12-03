import { spawn } from "node:child_process";
import { Resolver } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import { availableParallelism, totalmem } from "node:os";
import ENV from "../../config/environment.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import ApiError from "../../utils/error/api-error.js";
import Logger from "../../utils/logger/logger.js";
import type ThumbnailService from "../thumbnail-service.js";
import type { CreateThumbnailParams, RegisterThumbnailBatchParams } from "../../types/thumbnail/thumbnail-service.js";
import type {
    CpuSample,
    ResourceUsage,
    ResourceUsageParams,
    ThumbnailBatch,
    ThumbnailJob,
    ThumbnailGenerationParams,
    ThumbnailMediaParams,
    ThumbnailJobOutcome
} from "../../types/thumbnail/default-thumbnail-service.js";

const {
    thumbnailBatchStarted,
    thumbnailBatchCompleted,
    thumbnailBatchFailed,
    thumbnailBatchExpired,
    thumbnailBatchCancelled,
    thumbnailSchedulerFailed,
    thumbnailSchedulerResourcesUnavailable,
    thumbnailGenerationFailed: thumbnailGenerationFailedEvent,
    thumbnailGenerationTimeout: thumbnailGenerationTimeoutEvent
} = LOG_EVENT;

const {
    apiUrl,
    thumbnailCpuTarget,
    thumbnailInitialConcurrency,
    thumbnailMaxOutputSize,
    thumbnailMaxPixels,
    thumbnailMemoryTarget,
    thumbnailSchedulerInterval,
    thumbnailTimeout
} = ENV;
const {
    thumbnailRequestCancelled,
    thumbnailGenerationTimeout,
    thumbnailOutputTooLarge,
    thumbnailMediaInvalid,
    thumbnailGenerationFailed
} = API_ERROR;

/**
 * Streamed media thumbnail generator
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultThumbnailService implements ThumbnailService<Buffer> {
    private static readonly FFMPEG_PATH: typeof import("ffmpeg-static").default = createRequire(import.meta.url)(
        "ffmpeg-static"
    );
    private static readonly LOGGER = Logger.getLogger(DefaultThumbnailService);
    private static readonly DEMUXERS =
        "avi,asf,bmp_pipe,flv,gif,hevc,jpeg_pipe,matroska,mjpeg,mov,mpeg,mpegts,mpegvideo,ogg,png_pipe,tiff_pipe,webm,webp_pipe";
    private static readonly MAX_ALLOC = 256 * 1024 * 1024;
    private queue: ThumbnailJob[] = [];
    private active = 0;
    private targetConcurrency = thumbnailInitialConcurrency;
    private scheduler?: NodeJS.Timeout;
    private lastCpuSample?: CpuSample;
    private resourceWarningLogged = false;
    private readonly batches = new Map<string, ThumbnailBatch>();
    private schedulerVersion = 0;
    private schedulerSampling = false;
    private readonly sampleBatches = new Set<string>();
    private sampleUnbatchedWork = false;

    /**
     * Creates a JPEG thumbnail from a media session
     *
     * @param params.id Media session identifier
     * @param [params.batchId] Batch identifier
     * @param [params.signal] Request cancellation signal
     * @returns JPEG thumbnail
     */
    create({ id, batchId, signal }: CreateThumbnailParams) {
        return new Promise<Buffer>((resolve, reject) => {
            const job: ThumbnailJob = {
                id,
                batchId: batchId && this.addToBatch(batchId, id) ? batchId : undefined,
                signal,
                resolve,
                reject,
                cancel: () => {
                    const index = this.queue.indexOf(job);
                    if (index === -1) {
                        return;
                    }

                    this.queue.splice(index, 1);
                    signal?.removeEventListener("abort", job.cancel);
                    reject(DefaultThumbnailService.createCancelledError());
                    this.releaseBatch(job.batchId, "cancelled");
                    this.stopScheduler();
                }
            };
            signal?.addEventListener("abort", job.cancel, { once: true });
            this.queue.push(job);
            if (signal?.aborted) {
                job.cancel();
                return;
            }

            this.startScheduler();
            this.drainQueue();
        });
    }

    /**
     * Registers a thumbnail batch
     *
     * @param params.id Batch identifier
     * @param params.userId User identifier
     * @param params.files Media identifiers and sizes
     */
    registerBatch({ id, userId, files }: RegisterThumbnailBatchParams) {
        const batch: ThumbnailBatch = {
            startedAt: performance.now(),
            pending: 0,
            userId,
            files: new Map(),
            totalFiles: files.length,
            totalSize: files.reduce((total, file) => total + file.size, 0),
            generated: 0,
            failed: 0,
            expired: 0,
            peakActive: 0,
            active: 0,
            cancelled: 0,
            resourceBatches: new Set(),
            unbatchedWorkObserved: false
        };
        this.batches.set(id, batch);
        for (const file of files) {
            const timeout = setTimeout(() => {
                batch.files.delete(file.id);
                batch.expired += 1;
                this.finishBatch(id, batch);
            }, thumbnailTimeout);
            timeout.unref();
            batch.files.set(file.id, timeout);
        }

        DefaultThumbnailService.LOGGER.info({
            event: thumbnailBatchStarted,
            message: "Thumbnail batch started",
            context: `User: ${userId}\nBatch: ${id}\nFiles: ${files.length}\nSource size: ${batch.totalSize} bytes`
        });
        this.finishBatch(id, batch);
    }

    /**
     * Starts queued FFmpeg work while the current resource target allows it
     */
    private drainQueue(): void {
        while (this.active < this.targetConcurrency && this.queue.length) {
            const job = this.queue.shift();
            if (!job) {
                return;
            }

            if (job.signal?.aborted) {
                job.signal.removeEventListener("abort", job.cancel);
                job.reject(DefaultThumbnailService.createCancelledError());
                this.releaseBatch(job.batchId, "cancelled");
                continue;
            }

            this.active += 1;
            const batch = job.batchId ? this.batches.get(job.batchId) : undefined;
            if (batch && job.batchId) {
                batch.active += 1;
                batch.peakActive = Math.max(batch.peakActive, batch.active);
                this.sampleBatches.add(job.batchId);
            } else {
                this.sampleUnbatchedWork = true;
            }

            void this.runJob(job);
        }
    }

    private async runJob(job: ThumbnailJob): Promise<void> {
        let outcome: ThumbnailJobOutcome = "failed";
        try {
            const thumbnail = await this.generate({ id: job.id, batchId: job.batchId, signal: job.signal });
            outcome = "generated";
            job.resolve(thumbnail);
        } catch (error) {
            if (error instanceof ApiError) {
                if (error.code === thumbnailRequestCancelled) {
                    outcome = "cancelled";
                }

                job.reject(error);
                return;
            }

            DefaultThumbnailService.LOGGER.error({
                event: thumbnailGenerationFailedEvent,
                message: "Thumbnail generation failed",
                context: `Request: ${job.id}\nBatch: ${job.batchId ?? "unknown"}`,
                error
            });
            job.reject(
                new ApiError({
                    message: "No se pudo generar la miniatura",
                    apiError: thumbnailGenerationFailed,
                    cause: error
                })
            );
        } finally {
            job.signal?.removeEventListener("abort", job.cancel);
            this.active -= 1;
            const batch = job.batchId ? this.batches.get(job.batchId) : undefined;
            if (batch) {
                batch.active -= 1;
            }

            this.releaseBatch(job.batchId, outcome);
            this.drainQueue();
            this.stopScheduler();
        }
    }

    /**
     * Generates a JPEG thumbnail from a temporary media session
     *
     * @param params.id Media session identifier
     * @param [params.batchId] Batch identifier
     * @param [params.signal] Request cancellation signal
     * @returns JPEG thumbnail
     */
    private async generate({ id, batchId, signal }: CreateThumbnailParams): Promise<Buffer> {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), thumbnailTimeout);
        try {
            return await this.generateMedia({
                id,
                batchId,
                signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
            });
        } catch (error) {
            ApiError.handle([
                {
                    condition: Boolean(signal?.aborted),
                    execute: () => {
                        throw DefaultThumbnailService.createCancelledError();
                    }
                },
                {
                    condition: controller.signal.aborted,
                    message: "Se agotó el tiempo para generar la miniatura",
                    status: 504,
                    apiError: thumbnailGenerationTimeout,
                    execute: () => {
                        DefaultThumbnailService.LOGGER.warn({
                            event: thumbnailGenerationTimeoutEvent,
                            message: "Thumbnail generation timed out",
                            context: `Request: ${id}\nBatch: ${batchId ?? "unknown"}`
                        });
                    }
                }
            ]);
            throw error;
        } finally {
            clearTimeout(timeout);
        }
    }

    /**
     * Generates media output while observing request cancellation
     *
     * @param params.id Media session identifier
     * @param [params.batchId] Batch identifier
     * @param params.signal Generation cancellation signal
     * @returns JPEG thumbnail
     */
    private async generateMedia({ id, batchId, signal }: ThumbnailGenerationParams): Promise<Buffer> {
        const mediaUrl = await DefaultThumbnailService.getMediaUrl({ id, signal });
        signal.throwIfAborted();
        if (!DefaultThumbnailService.FFMPEG_PATH) {
            DefaultThumbnailService.LOGGER.error({
                event: thumbnailGenerationFailedEvent,
                message: "FFmpeg is unavailable",
                context: `Request: ${id}\nBatch: ${batchId ?? "unknown"}`
            });
            throw new ApiError({
                message: "No se pudo generar la miniatura",
                apiError: thumbnailGenerationFailed
            });
        }

        const childProcess = spawn(DefaultThumbnailService.FFMPEG_PATH, [
            "-nostdin",
            "-loglevel",
            "error",
            "-max_alloc",
            String(DefaultThumbnailService.MAX_ALLOC),
            "-threads",
            "2",
            "-filter_threads",
            "2",
            "-filter_complex_threads",
            "2",
            "-protocol_whitelist",
            "http,tcp,pipe",
            "-format_whitelist",
            DefaultThumbnailService.DEMUXERS,
            "-max_pixels",
            String(thumbnailMaxPixels),
            "-i",
            mediaUrl,
            "-map",
            "0:v:0",
            "-frames:v",
            "1",
            "-vf",
            "scale=320:320:force_original_aspect_ratio=decrease",
            "-c:v",
            "mjpeg",
            "-f",
            "image2pipe",
            "pipe:1"
        ]);
        const chunks: Buffer[] = [];
        let outputSize = 0;
        let cancelled = false;
        let diagnostic = "";
        childProcess.stderr.setEncoding("utf8");
        childProcess.stderr.on("data", (text: string) => {
            diagnostic += text;
        });
        const cancel = () => {
            cancelled = true;
            childProcess.kill("SIGKILL");
        };
        signal.addEventListener("abort", cancel, { once: true });

        childProcess.stdout.on("data", (chunk) => {
            outputSize += chunk.length;
            if (outputSize > thumbnailMaxOutputSize) {
                childProcess.kill("SIGKILL");
                return;
            }

            chunks.push(chunk);
        });
        const completed = new Promise<Buffer>((resolve, reject) => {
            childProcess.once("error", reject);
            childProcess.once("close", (code, processSignal) => {
                if (cancelled) {
                    reject(DefaultThumbnailService.createCancelledError());
                    return;
                }

                if (outputSize > thumbnailMaxOutputSize) {
                    reject(
                        new ApiError({
                            message: "La miniatura supera el tamaño permitido",
                            status: 413,
                            apiError: thumbnailOutputTooLarge
                        })
                    );
                    return;
                }

                if (code !== 0 || !outputSize) {
                    if (diagnostic || processSignal || code !== 0) {
                        DefaultThumbnailService.LOGGER[processSignal ? "error" : "warn"]({
                            event: thumbnailGenerationFailedEvent,
                            message: "FFmpeg thumbnail generation failed",
                            context: `Request: ${id}\nBatch: ${batchId ?? "unknown"}`,
                            error: { exitCode: code, signal: processSignal, stderr: diagnostic || undefined }
                        });
                    }

                    reject(
                        new ApiError({
                            message: processSignal
                                ? "No se pudo generar la miniatura"
                                : "El archivo multimedia no es válido",
                            status: processSignal ? 500 : 422,
                            apiError: processSignal ? thumbnailGenerationFailed : thumbnailMediaInvalid,
                            context: { exitCode: code }
                        })
                    );
                    return;
                }

                resolve(Buffer.concat(chunks, outputSize));
            });
        });

        try {
            return await completed;
        } finally {
            signal.removeEventListener("abort", cancel);
        }
    }

    private addToBatch(id: string, fileId: string): boolean {
        const batch = this.batches.get(id);
        const timeout = batch?.files.get(fileId);
        if (!batch || !timeout) {
            return false;
        }

        clearTimeout(timeout);
        batch.files.delete(fileId);
        batch.pending += 1;
        return true;
    }

    private releaseBatch(id: string | undefined, outcome: ThumbnailJobOutcome): void {
        const batch = id ? this.batches.get(id) : undefined;
        if (!id || !batch) {
            return;
        }

        batch.pending -= 1;
        batch[outcome] += 1;

        this.finishBatch(id, batch);
    }

    private finishBatch(id: string, batch: ThumbnailBatch): void {
        if (batch.pending || batch.files.size) {
            return;
        }

        batch.finishedAt = performance.now();
        if (!this.sampleBatches.has(id)) {
            this.logBatch(id, batch, batch.finishedAt);
        }
    }

    private logBatch(id: string, batch: ThumbnailBatch, finishedAt: number): void {
        this.batches.delete(id);
        let event: string = thumbnailBatchCompleted;
        let message = "Thumbnail batch completed";
        if (batch.cancelled) {
            event = thumbnailBatchCancelled;
            message = "Thumbnail batch finished with cancellations";
        }

        if (batch.failed) {
            event = thumbnailBatchFailed;
            message = "Thumbnail batch finished with failures";
        }

        if (batch.expired) {
            event = thumbnailBatchExpired;
            message = "Thumbnail batch expired";
        }

        DefaultThumbnailService.LOGGER.info({
            event,
            message,
            context: `User: ${batch.userId}\nBatch: ${id}\nFiles: ${batch.totalFiles}\nGenerated: ${batch.generated}\nFailed: ${batch.failed}\nCancelled: ${batch.cancelled}\nExpired: ${batch.expired}\nSource size: ${batch.totalSize} bytes\nDuration: ${finishedAt - batch.startedAt} ms\nPeak active jobs: ${batch.peakActive}\nSampled container batches: ${[...batch.resourceBatches].join(", ") || "unavailable"}\nUnbatched work observed: ${batch.unbatchedWorkObserved}\nContainer peak CPU: ${batch.peakCpu === undefined ? "unavailable" : `${batch.peakCpu * 100}%`}\nCPU target: ${thumbnailCpuTarget}%\nCPU target reached: ${batch.peakCpu === undefined ? "unknown" : batch.peakCpu * 100 >= thumbnailCpuTarget}\nContainer peak memory: ${batch.peakMemory === undefined ? "unavailable" : `${batch.peakMemory * 100}%`}\nMemory target: ${thumbnailMemoryTarget}%\nMemory target reached: ${batch.peakMemory === undefined ? "unknown" : batch.peakMemory * 100 >= thumbnailMemoryTarget}\nSampling interval: ${thumbnailSchedulerInterval} ms`
        });
    }

    private startScheduler(): void {
        if (this.scheduler) {
            return;
        }

        this.scheduler = setInterval(() => this.updateScheduler(), thumbnailSchedulerInterval);
        this.schedulerVersion += 1;
        this.scheduler.unref();
        this.updateScheduler();
    }

    private stopScheduler(): void {
        if (this.queue.length || this.active || !this.scheduler) {
            return;
        }

        if ([...this.sampleBatches].some((id) => this.batches.get(id)?.finishedAt !== undefined)) {
            this.updateScheduler();
            return;
        }

        clearInterval(this.scheduler);
        this.scheduler = undefined;
        this.schedulerVersion += 1;
        this.lastCpuSample = undefined;
        this.sampleBatches.clear();
        this.sampleUnbatchedWork = false;
        this.targetConcurrency = thumbnailInitialConcurrency;
    }

    private updateScheduler(): void {
        if (this.schedulerSampling) {
            return;
        }

        this.schedulerSampling = true;
        const version = this.schedulerVersion;
        void this.adjustConcurrency(version)
            .catch((error: unknown) => {
                DefaultThumbnailService.LOGGER.error({
                    event: thumbnailSchedulerFailed,
                    message: "Thumbnail scheduler failed",
                    error
                });
            })
            .finally(() => {
                this.schedulerSampling = false;
                if (this.scheduler && version !== this.schedulerVersion) {
                    this.updateScheduler();
                    return;
                }

                this.stopScheduler();
            });
    }

    /**
     * Adjusts queued work admission from the container resource usage
     *
     * @param version Scheduler version
     */
    private async adjustConcurrency(version: number): Promise<void> {
        const usage = await this.getResourceUsage(version);
        if (!this.scheduler || version !== this.schedulerVersion) {
            return;
        }

        this.recordBatchSample(usage);
        if (!usage) {
            return;
        }

        if (usage.cpu === undefined) {
            return;
        }

        const hasCapacity = usage.cpu < thumbnailCpuTarget / 100 && usage.memory < thumbnailMemoryTarget / 100;
        if (hasCapacity) {
            this.targetConcurrency += 1;
        } else {
            this.targetConcurrency = Math.max(1, this.active - 1);
        }

        this.drainQueue();
    }

    /**
     * Attributes the shared sample to every batch that worked during its interval
     *
     * @param usage Container resource usage, or null when unavailable
     */
    private recordBatchSample(usage: ResourceUsage | null): void {
        for (const id of this.sampleBatches) {
            const batch = this.batches.get(id);
            if (!batch) {
                continue;
            }

            if (usage) {
                if (usage.cpu !== undefined) {
                    batch.peakCpu = Math.max(batch.peakCpu ?? 0, usage.cpu);
                }

                batch.peakMemory = Math.max(batch.peakMemory ?? 0, usage.memory);
                batch.unbatchedWorkObserved ||= this.sampleUnbatchedWork;
                for (const contributor of this.sampleBatches) {
                    batch.resourceBatches.add(contributor);
                }
            }

            if (batch.finishedAt !== undefined) {
                this.logBatch(id, batch, batch.finishedAt);
            }
        }

        if (!usage) {
            return;
        }

        this.sampleBatches.clear();
        let batchJobs = 0;
        for (const [id, { active }] of this.batches) {
            if (active > 0) {
                this.sampleBatches.add(id);
                batchJobs += active;
            }
        }

        this.sampleUnbatchedWork = this.active > batchJobs;
    }

    /**
     * Returns current CPU and memory usage from the container cgroup
     *
     * @param version Scheduler version
     * @returns Memory usage and available CPU ratio, or null when unavailable
     */
    private async getResourceUsage(version: number): Promise<ResourceUsage | null> {
        try {
            const [cpuStat, cpuMax, memoryCurrent, memoryMax] = await Promise.all([
                readFile("/sys/fs/cgroup/cpu.stat", "utf8"),
                readFile("/sys/fs/cgroup/cpu.max", "utf8"),
                readFile("/sys/fs/cgroup/memory.current", "utf8"),
                readFile("/sys/fs/cgroup/memory.max", "utf8")
            ]);
            const cpuUsage = Number(cpuStat.match(/^usage_usec\s+(\d+)$/m)?.[1]);
            const [quota, period] = cpuMax.trim().split(" ");
            const cpuLimit = quota === "max" ? availableParallelism() : Number(quota) / Number(period);
            if (version !== this.schedulerVersion) {
                return null;
            }

            return this.calculateUsage({
                cpuUsage,
                cpuLimit,
                memoryCurrent: Number(memoryCurrent.trim()),
                memoryLimit: memoryMax.trim() === "max" ? totalmem() : Number(memoryMax.trim())
            });
        } catch {
            return this.getLegacyResourceUsage(version);
        }
    }

    /**
     * Returns container usage from cgroup v1 when cgroup v2 is unavailable
     *
     * @param version Scheduler version
     * @returns Memory usage and available CPU ratio, or null when unavailable
     */
    private async getLegacyResourceUsage(version: number): Promise<ResourceUsage | null> {
        try {
            const [cpuUsage, cpuQuota, cpuPeriod, memoryCurrent, memoryLimit] = await Promise.all([
                readFile("/sys/fs/cgroup/cpuacct/cpuacct.usage", "utf8"),
                readFile("/sys/fs/cgroup/cpu/cpu.cfs_quota_us", "utf8"),
                readFile("/sys/fs/cgroup/cpu/cpu.cfs_period_us", "utf8"),
                readFile("/sys/fs/cgroup/memory/memory.usage_in_bytes", "utf8"),
                readFile("/sys/fs/cgroup/memory/memory.limit_in_bytes", "utf8")
            ]);
            const quota = Number(cpuQuota.trim());
            const period = Number(cpuPeriod.trim());
            if (version !== this.schedulerVersion) {
                return null;
            }

            return this.calculateUsage({
                cpuUsage: Number(cpuUsage.trim()) / 1000,
                cpuLimit: quota < 0 ? availableParallelism() : quota / period,
                memoryCurrent: Number(memoryCurrent.trim()),
                memoryLimit: Math.min(Number(memoryLimit.trim()), totalmem())
            });
        } catch (error) {
            if (version !== this.schedulerVersion) {
                return null;
            }

            if (!this.resourceWarningLogged) {
                DefaultThumbnailService.LOGGER.warn({
                    event: thumbnailSchedulerResourcesUnavailable,
                    message: "Resource usage is unavailable; retaining the current concurrency target",
                    error
                });
                this.resourceWarningLogged = true;
            }

            return null;
        }
    }

    /**
     * Calculates the CPU delta and current memory ratio from cgroup samples
     *
     * @param params.cpuUsage Consumed CPU microseconds
     * @param params.cpuLimit CPU cores available to the container
     * @param params.memoryCurrent Consumed memory bytes
     * @param params.memoryLimit Available memory bytes
     * @returns Memory usage and available CPU ratio, or null for an invalid sample
     */
    private calculateUsage({
        cpuUsage,
        cpuLimit,
        memoryCurrent,
        memoryLimit
    }: ResourceUsageParams): ResourceUsage | null {
        const memory = memoryCurrent / memoryLimit;
        if (!Number.isFinite(cpuUsage) || !Number.isFinite(cpuLimit) || cpuLimit <= 0 || !Number.isFinite(memory)) {
            return null;
        }

        const now = performance.now();
        const previous = this.lastCpuSample;
        this.lastCpuSample = { usage: cpuUsage, time: now };
        if (!previous || now <= previous.time) {
            return { memory };
        }

        const cpu = (cpuUsage - previous.usage) / ((now - previous.time) * 1000 * cpuLimit);
        return Number.isFinite(cpu) && cpu >= 0 ? { cpu, memory } : null;
    }

    /**
     * Resolves the internal API hostname before invoking static FFmpeg
     *
     * @param params.id Media session identifier
     * @param params.signal Resolution cancellation signal
     * @returns Resolved media URL
     */
    private static async getMediaUrl({ id, signal }: ThumbnailMediaParams): Promise<string> {
        signal.throwIfAborted();
        const mediaUrl = new URL(`/ftp/media/${id}`, apiUrl);
        if (!isIP(mediaUrl.hostname)) {
            const resolver = new Resolver();
            const cancel = () => resolver.cancel();
            signal.addEventListener("abort", cancel, { once: true });
            try {
                [mediaUrl.hostname] = await resolver.resolve4(mediaUrl.hostname);
            } finally {
                signal.removeEventListener("abort", cancel);
            }
        }

        return mediaUrl.href;
    }

    private static createCancelledError(): ApiError {
        return new ApiError({
            message: "La solicitud fue cancelada",
            status: 499,
            apiError: thumbnailRequestCancelled
        });
    }
}
