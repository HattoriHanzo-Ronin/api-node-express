import { DatabaseError } from "pg-protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";

const LOGGER = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("../../../../src/utils/logger/logger.js", () => ({ default: { getLogger: () => LOGGER } }));

import PostgresErrors from "../../../../src/utils/error/postgres/postgres-errors.js";
import ApiError from "../../../../src/utils/error/api-error.js";

describe("PostgresErrors", () => {
    beforeEach(() => vi.clearAllMocks());

    it.each([
        [PostgresErrors.users, "23505", "users_username_unique", "USER_USERNAME_ALREADY_EXISTS", 409],
        [PostgresErrors.users, "23503", "ftp_operations_user_id_fk", "USER_HAS_FTP_OPERATIONS", 409],
        [PostgresErrors.connections, "23505", "connections_mac_unique", "CONNECTION_MAC_ALREADY_EXISTS", 409],
        [PostgresErrors.connections, "23503", "connections_device_id_fk", "DEVICE_NOT_FOUND", 404],
        [PostgresErrors.devices, "23505", "devices_name_unique", "DEVICE_NAME_ALREADY_EXISTS", 409],
        [PostgresErrors.devices, "23505", "devices_ip_unique", "DEVICE_IP_ALREADY_IN_USE", 409],
        [PostgresErrors.devices, "23503", "devices_active_operations_fk", "DEVICE_OPERATION_IN_PROGRESS", 409],
        [
            PostgresErrors.deviceOperations,
            "23505",
            "device_operations_active_device_unique_idx",
            "DEVICE_OPERATION_IN_PROGRESS",
            409
        ],
        [PostgresErrors.whitelist, "23505", "whitelist_pk", "WHITELIST_ALREADY_ALLOWED", 400],
        [PostgresErrors.whitelist, "23503", "whitelist_router_id_fk", "WHITELIST_ROUTER_NOT_FOUND", 404],
        [PostgresErrors.whitelist, "23503", "whitelist_connection_mac_fk", "CONNECTION_NOT_FOUND", 404],
        [PostgresErrors.refreshTokens, "23514", "refresh_tokens_user_active_check", "INVALID_TOKEN", 401],
        [PostgresErrors.refreshTokens, "23503", "refresh_tokens_user_id_fk", "REFRESH_TOKEN_USER_NOT_FOUND", 404]
    ] as const)("translates %s / %s / %s and preserves its cause", (translate, code, constraint, apiError, status) => {
        const error = Object.assign(new DatabaseError("constraint failed", 0, "error"), { code, constraint });
        let caught: unknown;
        try {
            translate(error);
        } catch (failure) {
            caught = failure;
        }

        expect(caught).toBeInstanceOf(ApiError);
        expect(caught).toMatchObject({ code: apiError, status, cause: error });
        expect(LOGGER.error).not.toHaveBeenCalled();
    });

    it.each([
        [PostgresErrors.users, "23505", "users_pk"],
        [PostgresErrors.connections, "23505", "connections_pk"],
        [PostgresErrors.refreshTokens, "23503", "another_foreign_key"],
        [PostgresErrors.refreshTokens, "23514", "refresh_tokens_user_active"],
        [PostgresErrors.deviceOperations, "23505", "device_operation_items_operation_id_position_unique"],
        [PostgresErrors.devices, "23514", "devices_active_operations_fk"],
        [PostgresErrors.whitelist, "23505", "whitelist_router_id_fk"]
    ] as const)("does not misclassify %s / %s / %s", (translate, code, constraint) => {
        const error = Object.assign(new DatabaseError("unexpected failure", 0, "error"), { code, constraint });
        expect(translate(error)).toBeUndefined();
        expect(LOGGER.error).not.toHaveBeenCalled();
    });

    it.each([
        PostgresErrors.users,
        PostgresErrors.connections,
        PostgresErrors.devices,
        PostgresErrors.deviceOperations,
        PostgresErrors.whitelist,
        PostgresErrors.refreshTokens
    ])("leaves non-PostgreSQL errors unchanged", (translate) => {
        const error = new ApiError({ message: "Error previo" });
        expect(translate(error)).toBeUndefined();
        expect(translate(Object.assign(new Error("unrelated"), { code: "23505" }))).toBeUndefined();
    });

    it("logs a generated whitelist key conflict once with its original cause", () => {
        const error = Object.assign(new DatabaseError("duplicate key", 0, "error"), {
            code: "23505",
            constraint: "whitelist_router_id_key_unique"
        });
        expect(() => PostgresErrors.whitelist(error)).toThrow("Error al generar la clave de autorización");
        expect(LOGGER.error).toHaveBeenCalledExactlyOnceWith({
            event: "database.operation.failed",
            message: "Failed to generate whitelist key",
            error
        });
    });
});
