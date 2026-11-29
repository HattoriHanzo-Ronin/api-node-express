import type { AuthUserParams } from "../auth/auth-facade.js";
import type { FtpDomainEntry } from "./ftp-mapper.js";
import type {
    FtpCreateUploadParams,
    FtpDirectoryParams,
    FtpDirectoryListParams,
    FtpDownloadParams,
    FtpEntriesParams,
    FtpMakeDirParams,
    FtpMoveParams,
    FtpRenameParams,
    FtpTransferParams,
    FtpUploadParams
} from "./ftp-service.js";

export type FtpFacadeDirectoryParams = Omit<FtpDirectoryParams, "authUser"> &
    AuthUserParams &
    Pick<FtpDirectoryListParams, "thumbnail">;

export type FtpDirectoryResponse = { hash: string; data: FtpDomainEntry[] };

export type FtpMoveResponse = { origin: FtpDirectoryResponse; destination: FtpDirectoryResponse };

export type FtpThumbnailParams = FtpFacadeDirectoryParams & { name: string };

export type FtpFacadeMakeDirParams = Omit<FtpMakeDirParams, "authUser" | "onApplying"> & AuthUserParams;

export type FtpFacadeMoveParams = Omit<FtpMoveParams, "authUser" | "onEntry" | "onComplete"> & AuthUserParams;

export type FtpFacadeRenameParams = Omit<FtpRenameParams, "authUser" | "onApplying"> & AuthUserParams;

export type FtpFacadeCreateUploadParams = Omit<FtpCreateUploadParams, "authUser" | "onPrepared" | "onExpired"> &
    AuthUserParams;

export type FtpFacadeUploadParams<File> = Omit<FtpUploadParams<File>, "authUser"> & AuthUserParams;

export type FtpFacadeTransferParams = Omit<FtpTransferParams, "authUser"> & AuthUserParams;

export type FtpFacadeEntriesParams = Omit<FtpEntriesParams, "authUser"> & AuthUserParams;

export type FtpFacadeDownloadParams<Stream> = Omit<FtpDownloadParams<Stream>, "authUser"> & AuthUserParams;
