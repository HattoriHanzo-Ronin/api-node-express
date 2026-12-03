import type UserRolesService from "../user-roles-service.js";
import type { UserRolesServiceDependencies } from "../../types/user-roles/default-user-roles-service.js";
import type { UserRole, UsersByIdParams } from "../../types/user-roles/user-roles-model.js";
import type { CreateUserRolesParams, ReplaceUserRolesParams } from "../../types/user-roles/user-roles-service.js";
import ApiError from "../../utils/error/api-error.js";
import Logger from "../../utils/logger/logger.js";
import LOG_EVENT from "../../config/log-events.js";
import API_ERROR from "../../config/errors.js";

const { aclRoleRequired, aclRoleCreateFailed, aclRoleUpdateFailed } = API_ERROR;

/**
 * Default user roles service
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultUserRolesService<Transaction> implements UserRolesService<Transaction> {
    private static readonly LOGGER = Logger.getLogger(DefaultUserRolesService);

    private readonly userRolesModel: UserRolesServiceDependencies<Transaction>["userRolesModel"];

    constructor({ userRolesModel }: UserRolesServiceDependencies<Transaction>) {
        this.userRolesModel = userRolesModel;
    }

    /**
     * Returns roles assigned to users
     *
     * @param params.usersId User identifiers
     * @returns User role assignments
     */
    async getByUsers({ usersId }: UsersByIdParams) {
        return this.userRolesModel.getByUsers({ usersId });
    }

    /**
     * Creates user role assignments
     *
     * @param params.clientTx Transaction client
     * @param params.userRoles User role assignments
     * @returns Created user role assignments
     */
    async createMany({ clientTx, userRoles }: CreateUserRolesParams<Transaction>) {
        return this.writeRoles({ clientTx, userRoles });
    }

    /**
     * Replaces roles assigned to a user
     *
     * @param params.clientTx Transaction client
     * @param params.userId User identifier
     * @param params.userRoles User role assignments
     * @returns Updated user role assignments
     */
    async replace({ clientTx, userId, userRoles }: ReplaceUserRolesParams<Transaction>) {
        return this.writeRoles({ clientTx, userId, userRoles });
    }

    private async writeRoles(
        params: CreateUserRolesParams<Transaction> | ReplaceUserRolesParams<Transaction>
    ): Promise<UserRole[]> {
        const { clientTx, userRoles } = params;
        const replacing = "userId" in params;
        try {
            ApiError.handle([
                {
                    condition: !userRoles,
                    message: "Se debe especificar al menos un rol para el usuario",
                    apiError: aclRoleRequired
                }
            ]);
            if (replacing) {
                await this.userRolesModel.deleteByUser({ clientTx, userId: params.userId });
            }

            return await this.userRolesModel.insertMany({ clientTx, userRoles: userRoles! });
        } catch (error) {
            ApiError.handle([
                {
                    condition: !(error instanceof ApiError && error.code === aclRoleRequired),
                    execute: () => {
                        if (!(error instanceof ApiError)) {
                            DefaultUserRolesService.LOGGER.error({
                                event: LOG_EVENT.databaseOperationFailed,
                                message: replacing ? "Failed to update user roles" : "Failed to create user roles",
                                error
                            });
                        }
                    },
                    message: replacing
                        ? "Error al actualizar los roles del usuario"
                        : "Error al crear los roles del usuario",
                    apiError: replacing ? aclRoleUpdateFailed : aclRoleCreateFailed,
                    cause: error
                }
            ]);
            throw error;
        }
    }
}
