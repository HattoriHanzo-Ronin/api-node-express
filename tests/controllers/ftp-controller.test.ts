import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import FtpController from "../../src/controllers/ftp-controller.js";

const NEXT: NextFunction = vi.fn();
const createFtpFacadeMock = () => ({
    dir: vi.fn(),
    getThumbnail: vi.fn(),
    streamMedia: vi.fn(),
    makeDir: vi.fn(),
    move: vi.fn(),
    copy: vi.fn(),
    rename: vi.fn(),
    createUpload: vi.fn(),
    uploadEntry: vi.fn(),
    completeUpload: vi.fn(),
    cancelTransfer: vi.fn(),
    createDownload: vi.fn(),
    downloadEntry: vi.fn(),
    delete: vi.fn()
});

describe("FtpController", () => {
    let ftpFacade: ReturnType<typeof createFtpFacadeMock>;
    let controller: FtpController;
    let req: Request<{ id: string; name: string } & Record<string, never>>;
    let res: Response;

    beforeEach(() => {
        ftpFacade = createFtpFacadeMock();
        controller = new FtpController({ ftpFacade });
        req = {
            params: {},
            query: {},
            body: {},
            file: undefined,
            user: { id: "user-id", roles: ["FTP"] }
        } as unknown as typeof req;
        res = {
            status: vi.fn().mockReturnThis(),
            set: vi.fn().mockReturnThis(),
            type: vi.fn().mockReturnThis(),
            attachment: vi.fn().mockReturnThis(),
            removeHeader: vi.fn(),
            json: vi.fn(),
            send: vi.fn()
        } as unknown as Response;
    });

    describe("dir", () => {
        it("should list ftp resources", async () => {
            ftpFacade.dir.mockResolvedValue({ hash: "directory-hash", data: [{ name: "docs", type: "DIR" }] });
            req.query.dir = "   files   ";
            await controller.dir(req, res, NEXT);
            expect(ftpFacade.dir).toHaveBeenCalledWith({ dir: "files", authUser: req.user });
            expect(res.set).toHaveBeenCalledWith("Data-Version", "directory-hash");
            expect(res.json).toHaveBeenCalledWith([{ name: "docs", type: "DIR" }]);
        });

        it("should use default dir when missing", async () => {
            ftpFacade.dir.mockResolvedValue({ hash: "directory-hash", data: [] });
            await controller.dir(req, res, NEXT);
            expect(ftpFacade.dir).toHaveBeenCalledWith({ dir: ".", authUser: req.user });
        });

        it("should fail when dir contains traversal", async () => {
            req.query.dir = "../secret";
            await expect(controller.dir(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
        });
    });

    describe("streamMedia", () => {
        it("should stream a temporary media range", async () => {
            req.params.id = "550e8400-e29b-41d4-a716-446655440000";
            req.headers = { range: "bytes=0-99" };
            req.method = "GET";
            await controller.streamMedia(req, res, NEXT);
            expect(ftpFacade.streamMedia).toHaveBeenCalledWith({
                id: req.params.id,
                range: req.headers.range,
                method: req.method,
                stream: res
            });
        });

        it("should reject invalid media identifiers", async () => {
            req.params.id = "invalid";
            req.headers = {};
            await expect(controller.streamMedia(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
        });
    });

    describe("getThumbnail", () => {
        it("should return a cached JPEG thumbnail", async () => {
            const thumbnail = Buffer.from("thumbnail");
            req.params.name = "photo.jpg";
            req.query.dir = "files";
            ftpFacade.getThumbnail.mockResolvedValue(thumbnail);
            await controller.getThumbnail(req, res, NEXT);
            expect(ftpFacade.getThumbnail).toHaveBeenCalledWith({
                dir: "files",
                name: "photo.jpg",
                authUser: req.user
            });
            expect(res.type).toHaveBeenCalledWith("jpeg");
            expect(res.send).toHaveBeenCalledWith(thumbnail);
        });

        it("should return no content when the file has no generated thumbnail", async () => {
            req.params.name = "photo.jpg";
            ftpFacade.getThumbnail.mockResolvedValue(null);
            await controller.getThumbnail(req, res, NEXT);
            expect(res.status).toHaveBeenCalledWith(204);
            expect(res.type).not.toHaveBeenCalled();
            expect(res.send).toHaveBeenCalledWith();
        });

        it("should propagate pending thumbnail errors", async () => {
            req.params.name = "photo.jpg";
            ftpFacade.getThumbnail.mockRejectedValue(new Error("La miniatura se está generando"));
            await expect(controller.getThumbnail(req, res, NEXT)).rejects.toThrow("La miniatura se está generando");
            expect(res.type).not.toHaveBeenCalled();
            expect(res.send).not.toHaveBeenCalled();
        });

        it("should fail when the file name is invalid", async () => {
            req.params.name = "../photo.jpg";
            req.query.dir = "files";
            await expect(controller.getThumbnail(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
        });

        it("should use root when dir is missing", async () => {
            req.params.name = "photo.jpg";
            await controller.getThumbnail(req, res, NEXT);
            expect(ftpFacade.getThumbnail).toHaveBeenCalledWith({ dir: ".", name: "photo.jpg", authUser: req.user });
        });
    });

    describe("makeDir", () => {
        it("should create a directory", async () => {
            const data = [{ name: "Nueva Carpeta", type: "DIR" }];
            ftpFacade.makeDir.mockResolvedValue({ hash: "directory-hash", data });
            req.body = { dir: "files", name: "   Nueva Carpeta   " };
            await controller.makeDir(req, res, NEXT);
            expect(ftpFacade.makeDir).toHaveBeenCalledWith({
                dir: "files",
                name: "Nueva Carpeta",
                authUser: req.user
            });
            expect(res.status).toHaveBeenCalledWith(201);
            expect(res.set).toHaveBeenCalledWith("Data-Version", "directory-hash");
            expect(res.json).toHaveBeenCalledWith(data);
        });

        it("should fail when name is missing", async () => {
            await expect(controller.makeDir(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
        });

        it("should fail when name is empty", async () => {
            req.body.name = "";
            await expect(controller.makeDir(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
        });

        it("should allow usual filename characters", async () => {
            req.body.name = "carpeta<>";
            ftpFacade.makeDir.mockResolvedValue({ hash: "directory-hash", data: [] });
            await expect(controller.makeDir(req, res, NEXT)).resolves.toBeUndefined();
        });
    });

    describe("copy", () => {
        it("allows a copy in the same directory", async () => {
            req.body = { dir: "files", destination: "files", entries: [{ name: "file.txt", type: "file" }] };
            ftpFacade.copy.mockResolvedValue({ hash: "directory-hash", data: [] });
            await controller.copy(req, res, NEXT);
            expect(ftpFacade.copy).toHaveBeenCalledWith({
                dir: "files",
                destination: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser: req.user
            });
            expect(res.set).toHaveBeenCalledWith("Data-Version", "directory-hash");
            expect(res.json).toHaveBeenCalledWith([]);
        });

        it("rejects a destination within a selected directory", async () => {
            req.body = { dir: "files", destination: "files/photos/inside", entries: [{ name: "photos", type: "DIR" }] };
            await expect(controller.copy(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
            expect(ftpFacade.copy).not.toHaveBeenCalled();
        });
    });

    describe("move", () => {
        it("should move ftp entries", async () => {
            const entries = [{ name: "file.txt", type: "file" }];
            req.body = { dir: "files", destination: "backup", entries };
            ftpFacade.move.mockResolvedValue({
                origin: { hash: "origin-hash", data: [] },
                destination: { hash: "destination-hash", data: entries }
            });
            await controller.move(req, res, NEXT);
            expect(ftpFacade.move).toHaveBeenCalledWith({
                dir: "files",
                destination: "backup",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser: req.user
            });
            expect(res.set).toHaveBeenCalledWith({
                "Origin-Version": "origin-hash",
                "Destination-Version": "destination-hash"
            });
            expect(res.json).toHaveBeenCalledWith({ origin: [], destination: entries });
        });

        it("should fail when destination contains traversal", async () => {
            req.body = { dir: "files", destination: "../backup", entries: [{ name: "file.txt", type: "FILE" }] };
            await expect(controller.move(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
        });

        it("should reject equal source and destination before opening the stream", async () => {
            req.body = { dir: "files", destination: "files", entries: [{ name: "file.txt", type: "FILE" }] };
            await expect(controller.move(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
            expect(ftpFacade.move).not.toHaveBeenCalled();
            expect(res.set).not.toHaveBeenCalled();
        });

        it.each(["files/photos", "files/photos/inside"])("rejects moving a directory into %s", async (destination) => {
            req.body = { dir: "files", destination, entries: [{ name: "photos", type: "DIR" }] };
            await expect(controller.move(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
            expect(ftpFacade.move).not.toHaveBeenCalled();
        });

        it("should reject the root as the implicit source and destination", async () => {
            req.body = { entries: [{ name: "file.txt", type: "FILE" }] };
            await expect(controller.move(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
            expect(ftpFacade.move).not.toHaveBeenCalled();
        });
    });

    describe("rename", () => {
        it("should rename a ftp entry", async () => {
            const data = [{ name: "renamed.txt", type: "FILE" }];
            ftpFacade.rename.mockResolvedValue({ hash: "directory-hash", data });
            req.body = { dir: "files", entry: { name: "file.txt", type: "file" }, newName: "renamed.txt" };
            await controller.rename(req, res, NEXT);
            expect(ftpFacade.rename).toHaveBeenCalledWith({
                dir: "files",
                entry: { name: "file.txt", type: "FILE" },
                newName: "renamed.txt",
                authUser: req.user
            });
            expect(res.set).toHaveBeenCalledWith("Data-Version", "directory-hash");
            expect(res.json).toHaveBeenCalledWith(data);
        });

        it("should fail when new name is equal to current name", async () => {
            req.body = { entry: { name: "file.txt", type: "FILE" }, newName: "file.txt" };
            await expect(controller.rename(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
        });
    });

    describe("upload", () => {
        it("should create an upload session", async () => {
            const session = { id: "550e8400-e29b-41d4-a716-446655440000", entries: [] };
            ftpFacade.createUpload.mockResolvedValue(session);
            req.body = { dir: "upload", entries: [{ path: "folder", type: "dir" }] };
            await controller.createUpload(req, res, NEXT);
            expect(ftpFacade.createUpload).toHaveBeenCalledWith({
                dir: "upload",
                entries: [{ path: "folder", type: "DIR" }],
                authUser: req.user
            });
            expect(res.status).toHaveBeenCalledWith(201);
            expect(res.json).toHaveBeenCalledWith(session);
        });

        it("should upload one session file", async () => {
            req.params.id = "550e8400-e29b-41d4-a716-446655440000";
            req.query.path = "folder/file.txt";
            req.query.offset = "90";
            req.file = {
                originalname: "file.txt",
                mimetype: "application/octet-stream",
                stream: new (await import("node:stream")).PassThrough()
            };
            ftpFacade.uploadEntry.mockResolvedValue({ nextOffset: 180 });
            await controller.uploadEntry(req, res, NEXT);
            expect(ftpFacade.uploadEntry).toHaveBeenCalledWith({
                id: req.params.id,
                entryPath: req.query.path,
                offset: 90,
                file: req.file,
                authUser: req.user
            });
            expect(res.json).toHaveBeenCalledWith({ nextOffset: 180 });
        });
    });

    describe("download", () => {
        it("should create a download session", async () => {
            const session = { id: "550e8400-e29b-41d4-a716-446655440000", entries: [] };
            ftpFacade.createDownload.mockResolvedValue(session);
            req.body = { dir: "files", entries: [{ name: "file.txt", type: "file" }] };
            await controller.createDownload(req, res, NEXT);
            expect(ftpFacade.createDownload).toHaveBeenCalledWith({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser: req.user
            });
            expect(res.json).toHaveBeenCalledWith(session);
        });

        it("should preserve the optional download offset contract", async () => {
            req.params.id = "550e8400-e29b-41d4-a716-446655440000";
            req.query = { path: "folder/file.txt", offset: "90" };
            await controller.downloadEntry(req, res, NEXT);
            expect(ftpFacade.downloadEntry).toHaveBeenCalledWith({
                id: req.params.id,
                entryPath: req.query.path,
                offset: 90,
                authUser: req.user,
                stream: res
            });
        });

        it("clears attachment headers when a download fails before sending its response", async () => {
            req.params.id = "550e8400-e29b-41d4-a716-446655440000";
            req.query.path = "file.txt";
            const failure = new Error("SFTP connection closed");
            ftpFacade.downloadEntry.mockRejectedValue(failure);

            await expect(controller.downloadEntry(req, res, NEXT)).rejects.toBe(failure);

            expect(res.removeHeader).toHaveBeenCalledWith("Content-Disposition");
            expect(res.removeHeader).toHaveBeenCalledWith("Content-Length");
            expect(res.removeHeader).toHaveBeenCalledWith("Content-Type");
        });

        it("should fail with empty entries", async () => {
            req.body.entries = [];
            await expect(controller.createDownload(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
        });

        it("should fail when entry contains traversal", async () => {
            req.body.entries = [{ name: "../file.txt", type: "FILE" }];
            await expect(controller.createDownload(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
        });
    });

    describe("duplicate paths", () => {
        const DUPLICATE_PATH_ERROR = {
            status: 400,
            code: "VALIDATION_FAILED",
            details: [{ field: "entries", message: "No se puede seleccionar la misma ruta más de una vez" }]
        };

        it.each([
            ["copy", { destination: "target" }],
            ["move", { destination: "target" }],
            ["delete", {}],
            ["createDownload", {}]
        ] as const)("rejects duplicate paths in %s even when their types differ", async (operation, options) => {
            req.body = {
                ...options,
                dir: "files",
                entries: [
                    { name: "same", type: "FILE" },
                    { name: " same ", type: "DIR" }
                ]
            };

            await expect(controller[operation](req, res, NEXT)).rejects.toMatchObject(DUPLICATE_PATH_ERROR);
            expect(ftpFacade[operation]).not.toHaveBeenCalled();
        });

        it("rejects duplicate upload paths after trimming", async () => {
            req.body = {
                dir: "files",
                entries: [
                    { path: "photos/dog.jpg", type: "FILE" },
                    { path: " photos/dog.jpg ", type: "FILE" }
                ]
            };

            await expect(controller.createUpload(req, res, NEXT)).rejects.toMatchObject(DUPLICATE_PATH_ERROR);
            expect(ftpFacade.createUpload).not.toHaveBeenCalled();
        });
    });

    describe("delete", () => {
        it("should delete ftp entries", async () => {
            const entries = [{ name: "file.txt", type: "file" }];
            req.body = { dir: "files", entries };
            ftpFacade.delete.mockResolvedValue({ hash: "directory-hash", data: [] });
            await controller.delete(req, res, NEXT);
            expect(ftpFacade.delete).toHaveBeenCalledWith({
                dir: "files",
                entries: [{ name: "file.txt", type: "FILE" }],
                authUser: req.user
            });
            expect(res.set).toHaveBeenCalledWith("Data-Version", "directory-hash");
            expect(res.json).toHaveBeenCalledWith([]);
        });

        it("should fail when entries are missing", async () => {
            await expect(controller.delete(req, res, NEXT)).rejects.toThrow("Error al validar los datos");
        });

        it.each([".", ".."])("rejects %s as a deletion entry", async (name) => {
            req.body = { dir: "files", entries: [{ name, type: "DIR" }] };
            await expect(controller.delete(req, res, NEXT)).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
            expect(ftpFacade.delete).not.toHaveBeenCalled();
        });
    });
});
