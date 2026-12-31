import z from "zod";
import { LOG_LEVELS, LOG_SERVICES, LOG_PAGE_SIZE } from "../config/log-services.js";
import utcLogDateSchema from "./common/utc-log-date-schema.js";
import ZodUtils from "../utils/zod-utils.js";

const { invalidEnum, typeRequired } = ZodUtils.ERROR_MESSAGES;
const LOG_QUERY_SCHEMA = z
    .object({
        service: z.enum(LOG_SERVICES, invalidEnum(Object.values(LOG_SERVICES))),
        date: utcLogDateSchema.optional(),
        page: z
            .string(typeRequired)
            .regex(/^\d+$/)
            .transform(Number)
            .pipe(
                z
                    .number()
                    .int()
                    .min(1)
                    .max(Math.floor(Number.MAX_SAFE_INTEGER / LOG_PAGE_SIZE))
            )
            .optional(),
        level: z.enum(LOG_LEVELS, invalidEnum(Object.values(LOG_LEVELS))).optional(),
        event: z.string(typeRequired).min(1).optional()
    })
    .refine(({ date, page, level, event }) => {
        return date !== undefined || (page === undefined && level === undefined && event === undefined);
    });

export default LOG_QUERY_SCHEMA;
