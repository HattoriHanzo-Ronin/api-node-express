import type {
    FtpControllerDependencies,
    FtpDirHandler,
    FtpStreamMediaHandler,
    FtpThumbnailHandler,
    FtpMakeDirHandler,
    FtpMoveHandler,
    FtpCopyHandler,
    FtpRenameHandler,
    FtpCreateUploadHandler,
    FtpUploadEntryHandler,
    FtpCompleteUploadHandler,
    FtpCancelTransferHandler,
    FtpCreateDownloadHandler,
    FtpDownloadEntryHandler,
    FtpDeleteHandler
} from "../types/ftp/ftp-controller.js";
import path from "node:path";
import FtpSchema from "../schemas/ftp-schema.js";
import ZodUtils from "../utils/zod-utils.js";

const {
    getDeleteSchema,
    getMediaSchema,
    getThumbnailSchema,
    getDirSchema,
    getMoveSchema,
    getCopySchema,
    getRenameSchema,
    getCreateDownloadSchema,
    getCreateUploadSchema,
    getDownloadEntrySchema,
    getMakeDirSchema,
    getTransferSchema,
    getUploadEntrySchema
} = FtpSchema;
const { validateData } = ZodUtils;

/**
 * FTP controller
 *
 * @author HattoriHanzo-Ronin
 */
export default class FtpController {
    private readonly ftpFacade: FtpControllerDependencies["ftpFacade"];

    constructor({ ftpFacade }: FtpControllerDependencies) {
        this.ftpFacade = ftpFacade;
    }

    dir: FtpDirHandler = async (req, res) => {
        const { query, user: authUser } = req;
        const { dir } = validateData(query, getDirSchema());
        const { hash, data } = await this.ftpFacade.dir({ dir, authUser });
        res.set("Data-Version", hash).json(data);
    };

    streamMedia: FtpStreamMediaHandler = async (req, res) => {
        const { params, headers, method } = req;
        const { id } = validateData(params, getMediaSchema());
        await this.ftpFacade.streamMedia({ id, range: headers.range, method, stream: res });
    };

    getThumbnail: FtpThumbnailHandler = async (req, res) => {
        const { params, query, user: authUser } = req;
        const { dir, name } = validateData({ ...query, ...params }, getThumbnailSchema());
        const thumbnail = await this.ftpFacade.getThumbnail({ dir, name, authUser });
        if (thumbnail === null) {
            res.status(204).send();
            return;
        }

        res.type("jpeg").send(thumbnail);
    };

    makeDir: FtpMakeDirHandler = async (req, res) => {
        const { body, user: authUser } = req;
        const { dir, name } = validateData(body, getMakeDirSchema());
        const { hash, data } = await this.ftpFacade.makeDir({ dir, name, authUser });
        res.set("Data-Version", hash).status(201).json(data);
    };

    move: FtpMoveHandler = async (req, res) => {
        const { body, user: authUser } = req;
        const { dir, entries, destination } = validateData(body, getMoveSchema());
        const { origin, destination: target } = await this.ftpFacade.move({ dir, entries, destination, authUser });
        res.set({ "Origin-Version": origin.hash, "Destination-Version": target.hash }).json({
            origin: origin.data,
            destination: target.data
        });
    };

    copy: FtpCopyHandler = async (req, res) => {
        const { body, user: authUser } = req;
        const { dir, entries, destination } = validateData(body, getCopySchema());
        const { hash, data } = await this.ftpFacade.copy({ dir, entries, destination, authUser });
        res.set("Data-Version", hash).json(data);
    };

    rename: FtpRenameHandler = async (req, res) => {
        const { body, user: authUser } = req;
        const { dir, entry, newName } = validateData(body, getRenameSchema());
        const { hash, data } = await this.ftpFacade.rename({ dir, entry, newName, authUser });
        res.set("Data-Version", hash).json(data);
    };

    createUpload: FtpCreateUploadHandler = async (req, res) => {
        const { body, user: authUser } = req;
        const { dir, entries } = validateData(body, getCreateUploadSchema());
        res.status(201).json(await this.ftpFacade.createUpload({ dir, entries, authUser }));
    };

    uploadEntry: FtpUploadEntryHandler = async (req, res) => {
        const { params, query, file, user: authUser } = req;
        try {
            const { id, path, offset } = validateData({ ...params, ...query }, getUploadEntrySchema());
            res.json(await this.ftpFacade.uploadEntry({ id, entryPath: path, offset, file, authUser }));
        } catch (error) {
            file?.stream.resume();
            throw error;
        }
    };

    completeUpload: FtpCompleteUploadHandler = async (req, res) => {
        const { params, user: authUser } = req;
        const { id } = validateData(params, getTransferSchema());
        const { hash, data } = await this.ftpFacade.completeUpload({ id, authUser });
        res.set("Data-Version", hash).json(data);
    };

    cancelTransfer: FtpCancelTransferHandler = async (req, res) => {
        const { params, user: authUser } = req;
        const { id } = validateData(params, getTransferSchema());
        await this.ftpFacade.cancelTransfer({ id, authUser });
        res.status(204).send();
    };

    createDownload: FtpCreateDownloadHandler = async (req, res) => {
        const { body, user: authUser } = req;
        const { dir, entries } = validateData(body, getCreateDownloadSchema());
        res.status(201).json(await this.ftpFacade.createDownload({ dir, entries, authUser }));
    };

    downloadEntry: FtpDownloadEntryHandler = async (req, res) => {
        const { params, query, user: authUser } = req;
        const { id, path: entryPath, offset } = validateData({ ...params, ...query }, getDownloadEntrySchema());
        res.attachment(path.posix.basename(entryPath));
        try {
            await this.ftpFacade.downloadEntry({ id, entryPath, offset, authUser, stream: res });
        } catch (error) {
            if (!res.headersSent) {
                res.removeHeader("Content-Disposition");
                res.removeHeader("Content-Length");
                res.removeHeader("Content-Type");
            }

            throw error;
        }
    };

    delete: FtpDeleteHandler = async (req, res) => {
        const { body, user: authUser } = req;
        const { dir, entries } = validateData(body, getDeleteSchema());
        const { hash, data } = await this.ftpFacade.delete({ dir, entries, authUser });
        res.set("Data-Version", hash).json(data);
    };
}
