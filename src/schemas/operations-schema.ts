import z from "zod";
import {
    DEVICE_OPERATION_STATUS,
    DEVICE_OPERATION_TYPE,
    FTP_OPERATION_STATUS,
    FTP_OPERATION_TYPE
} from "../config/constants.js";
import idSchema from "./common/id-schema.js";
import ZodUtils from "../utils/zod-utils.js";

const FTP_PERSISTED_OPERATION_TYPES = Object.values(FTP_OPERATION_TYPE).filter(
    (type) => type !== FTP_OPERATION_TYPE.list
);
const { invalidEnum, typeNotRequired, typeRequired } = ZodUtils.ERROR_MESSAGES;
const MAX_PAGE_SIZE = 100;
const MAX_PAGE = Math.floor(Number.MAX_SAFE_INTEGER / MAX_PAGE_SIZE);
const POSITIVE_INTEGER_SCHEMA = z.coerce
    .number(typeNotRequired)
    .int("Debe ser un número entero")
    .min(1, "El mínimo es 1");
const PAGINATION_SCHEMA = z.object({
    page: POSITIVE_INTEGER_SCHEMA.max(MAX_PAGE, `La página máxima es ${MAX_PAGE}`).default(1),
    pageSize: POSITIVE_INTEGER_SCHEMA.max(MAX_PAGE_SIZE, `El máximo es ${MAX_PAGE_SIZE}`).default(25)
});
const FAILED_DEVICE_OPERATIONS_QUERY_SCHEMA = PAGINATION_SCHEMA.extend({
    deviceId: idSchema.shape.id.optional(),
    routerId: idSchema.shape.id.optional(),
    type: z.enum(DEVICE_OPERATION_TYPE, invalidEnum(Object.values(DEVICE_OPERATION_TYPE))).optional()
});
const DEVICE_OPERATIONS_QUERY_SCHEMA = FAILED_DEVICE_OPERATIONS_QUERY_SCHEMA.extend({
    status: z.enum(DEVICE_OPERATION_STATUS, invalidEnum(Object.values(DEVICE_OPERATION_STATUS))).optional()
});
const FTP_OPERATIONS_QUERY_SCHEMA = PAGINATION_SCHEMA.extend({
    parentId: idSchema.shape.id.optional(),
    userId: idSchema.shape.id.optional(),
    type: z.enum(FTP_PERSISTED_OPERATION_TYPES, invalidEnum(FTP_PERSISTED_OPERATION_TYPES)).optional(),
    status: z.enum(FTP_OPERATION_STATUS, invalidEnum(Object.values(FTP_OPERATION_STATUS))).optional()
});
const DEVICE_OPERATION_ITEM_PARAMS_SCHEMA = idSchema.extend({ itemId: idSchema.shape.id });
const RESOLVE_DEVICE_OPERATION_ITEM_SCHEMA = z.object({ resolved: z.boolean(typeRequired) });

export {
    DEVICE_OPERATIONS_QUERY_SCHEMA,
    FAILED_DEVICE_OPERATIONS_QUERY_SCHEMA,
    FTP_OPERATIONS_QUERY_SCHEMA,
    DEVICE_OPERATION_ITEM_PARAMS_SCHEMA,
    RESOLVE_DEVICE_OPERATION_ITEM_SCHEMA
};
