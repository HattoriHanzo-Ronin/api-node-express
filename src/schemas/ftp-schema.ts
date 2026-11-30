import z, { type RefinementCtx } from "zod";
import path from "node:path";
import type { FtpEntry, FtpTransferEntry } from "../types/ftp/ftp-service.js";
import type { FtpMoveSchemaData, FtpRenameSchemaData } from "../types/ftp/ftp-schema.js";
import ZodUtils from "../utils/zod-utils.js";
import { FILE_TYPE } from "../config/constants.js";
import { DIR_SCHEMA, PATH_SCHEMA } from "./common/dir-schema.js";
import idSchema from "./common/id-schema.js";

const {
    handleValidationIssues,
    zodEnumIgnoreCase,
    withSuperRefine,
    ERROR_MESSAGES: { typeRequired, format, emptyArray, emptyString, invalidEnum }
} = ZodUtils;
const FILE_TYPES = Object.values(FILE_TYPE);
const { dir } = DIR_SCHEMA.shape;
const NAME_SCHEMA = z
    .string(typeRequired)
    .trim()
    .min(1, emptyString)
    .regex(/^[^\p{Cc}/\\]+$/u, format);
const ENTRY_SCHEMA = z.object({
    type: zodEnumIgnoreCase(z.enum(FILE_TYPES, invalidEnum(FILE_TYPES)), typeRequired),
    name: NAME_SCHEMA
});
const OFFSET_SCHEMA = z.coerce.number().int().nonnegative().optional();
const TRANSFER_ENTRY_SCHEMA = z.object({
    type: zodEnumIgnoreCase(z.enum(FILE_TYPES, invalidEnum(FILE_TYPES)), typeRequired),
    path: PATH_SCHEMA,
    size: z.number().int().nonnegative().optional()
});

/**
 * Factory for FTP validation schemas
 *
 * @author HattoriHanzo-Ronin
 */
export default class FtpSchema {
    private static readonly DUPLICATE_ENTRIES = "No se puede seleccionar la misma ruta más de una vez";
    private static readonly ENTRIES_SCHEMA = FtpSchema.uniqueEntriesSchema(ENTRY_SCHEMA);
    private static readonly COPY_MOVE_SCHEMA = z.object({ dir, entries: FtpSchema.ENTRIES_SCHEMA, destination: dir });
    private static readonly TRANSFER_ENTRIES_SCHEMA = FtpSchema.uniqueEntriesSchema(TRANSFER_ENTRY_SCHEMA);

    /**
     * Returns the directory schema
     *
     * @returns Validation schema
     */
    static getDirSchema(): z.ZodObject<{ dir: typeof dir }> {
        return z.object({ dir });
    }

    /**
     * Returns the media session schema
     *
     * @returns Validation schema
     */
    static getMediaSchema(): z.ZodObject<typeof idSchema.shape> {
        return idSchema;
    }

    /**
     * Returns the thumbnail schema
     *
     * @returns Validation schema
     */
    static getThumbnailSchema(): z.ZodObject<{ dir: typeof dir; name: typeof NAME_SCHEMA }> {
        return z.object({ dir, name: NAME_SCHEMA });
    }

    /**
     * Returns the directory creation schema
     *
     * @returns Validation schema
     */
    static getMakeDirSchema(): z.ZodObject<{ dir: typeof dir; name: typeof NAME_SCHEMA }> {
        return z.object({ dir, name: NAME_SCHEMA });
    }

    /**
     * Returns the move schema
     *
     * @returns Validation schema
     */
    static getMoveSchema(): typeof FtpSchema.COPY_MOVE_SCHEMA {
        return withSuperRefine(FtpSchema.COPY_MOVE_SCHEMA, FtpSchema.moveCases);
    }

    /**
     * Returns the copy schema
     *
     * @returns Validation schema
     */
    static getCopySchema(): typeof FtpSchema.COPY_MOVE_SCHEMA {
        return withSuperRefine(FtpSchema.COPY_MOVE_SCHEMA, FtpSchema.destinationCases);
    }

    /**
     * Returns the rename schema
     *
     * @returns Validation schema
     */
    static getRenameSchema(): z.ZodObject<{
        dir: typeof dir;
        entry: typeof ENTRY_SCHEMA;
        newName: typeof NAME_SCHEMA;
    }> {
        return withSuperRefine(z.object({ dir, entry: ENTRY_SCHEMA, newName: NAME_SCHEMA }), FtpSchema.renameCases);
    }

    /**
     * Returns the upload session schema
     *
     * @returns Validation schema
     */
    static getCreateUploadSchema(): z.ZodObject<{
        dir: typeof dir;
        entries: typeof FtpSchema.TRANSFER_ENTRIES_SCHEMA;
    }> {
        return z.object({ dir, entries: FtpSchema.TRANSFER_ENTRIES_SCHEMA });
    }

    /**
     * Returns the upload entry schema
     *
     * @returns Validation schema
     */
    static getUploadEntrySchema(): z.ZodObject<{
        id: typeof idSchema.shape.id;
        path: typeof PATH_SCHEMA;
        offset: typeof OFFSET_SCHEMA;
    }> {
        return z.object({ id: idSchema.shape.id, path: PATH_SCHEMA, offset: OFFSET_SCHEMA });
    }

    /**
     * Returns the transfer session schema
     *
     * @returns Validation schema
     */
    static getTransferSchema(): z.ZodObject<typeof idSchema.shape> {
        return idSchema;
    }

    /**
     * Returns the download session schema
     *
     * @returns Validation schema
     */
    static getCreateDownloadSchema(): z.ZodObject<{ dir: typeof dir; entries: typeof FtpSchema.ENTRIES_SCHEMA }> {
        return z.object({ dir, entries: FtpSchema.ENTRIES_SCHEMA });
    }

    /**
     * Returns the download entry schema
     *
     * @returns Validation schema
     */
    static getDownloadEntrySchema(): z.ZodObject<{
        id: typeof idSchema.shape.id;
        path: typeof PATH_SCHEMA;
        offset: typeof OFFSET_SCHEMA;
    }> {
        return z.object({ id: idSchema.shape.id, path: PATH_SCHEMA, offset: OFFSET_SCHEMA });
    }

    /**
     * Returns the deletion schema
     *
     * @returns Validation schema
     */
    static getDeleteSchema(): z.ZodObject<{ dir: typeof dir; entries: typeof FtpSchema.ENTRIES_SCHEMA }> {
        const name = NAME_SCHEMA.refine((value) => value !== "." && value !== "..", "Ruta no válida");
        return z.object({ dir, entries: FtpSchema.uniqueEntriesSchema(ENTRY_SCHEMA.extend({ name })) });
    }

    private static uniqueEntriesSchema<EntrySchema extends z.ZodType<FtpEntry | FtpTransferEntry>>(
        entrySchema: EntrySchema
    ): z.ZodArray<EntrySchema> {
        return z
            .array(entrySchema, typeRequired)
            .min(1, emptyArray)
            .refine((entries) => {
                const paths = entries.map((entry) => ("path" in entry ? entry.path : entry.name));
                return new Set(paths).size === entries.length;
            }, FtpSchema.DUPLICATE_ENTRIES);
    }

    private static renameCases({ entry, newName }: FtpRenameSchemaData, ctx: RefinementCtx): void {
        return handleValidationIssues(
            [{ condition: entry.name === newName, path: ["newName"], message: "El nuevo nombre debe ser diferente" }],
            ctx
        );
    }

    private static moveCases(data: FtpMoveSchemaData, ctx: RefinementCtx): void {
        const { dir, destination } = data;
        handleValidationIssues(
            [
                {
                    condition: dir === destination,
                    path: ["destination"],
                    message: "El destino debe ser diferente al origen"
                }
            ],
            ctx
        );
        FtpSchema.destinationCases(data, ctx);
    }

    private static destinationCases({ dir, entries, destination }: FtpMoveSchemaData, ctx: RefinementCtx): void {
        const target = path.posix.normalize(destination);
        return handleValidationIssues(
            [
                {
                    condition: entries.some(({ name, type }) => {
                        const source = path.posix.join(dir, name);
                        return type === FILE_TYPE.dir && (target === source || target.startsWith(`${source}/`));
                    }),
                    path: ["destination"],
                    message: "El destino no puede estar dentro de una carpeta seleccionada"
                }
            ],
            ctx
        );
    }
}
