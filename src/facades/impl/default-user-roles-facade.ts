import type UserRolesFacade from "../user-roles-facade.js";
import type { UserRolesFacadeDependencies } from "../../types/user-roles/default-user-roles-facade.js";
import type { UserAclByUser, UserRolesWriteParams } from "../../types/user-roles/user-roles-facade.js";
import type { UserAcl } from "../../types/user-roles/user-roles-mapper.js";
import type { UsersByIdParams } from "../../types/user-roles/user-roles-model.js";

/**
 * Default user roles facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultUserRolesFacade<Transaction> implements UserRolesFacade<Transaction> {
    constructor(private readonly dependencies: UserRolesFacadeDependencies<Transaction>) {}

    /**
     * Returns user ACL data indexed by user identifier
     *
     * @param params.usersId Validated user identifiers
     * @returns User ACL data
     */
    async getByUsers({ usersId }: UsersByIdParams) {
        return this.dependencies.userRolesMapper.rolesByUsersToDomain(
            await this.dependencies.userRolesService.getByUsers({ usersId })
        ) as UserAclByUser;
    }

    /**
     * Creates user roles
     *
     * @param params.clientTx Transaction client
     * @param params.userId User identifier
     * @param params.roles User roles
     * @param params.scope Administrative scope
     * @returns User ACL data
     */
    async createMany({ clientTx, ...userRoles }: UserRolesWriteParams<Transaction>) {
        const source = await this.dependencies.userRolesService.createMany({
            clientTx,
            userRoles: this.dependencies.userRolesMapper.rolesToPersistence(userRoles)
        });
        return this.dependencies.userRolesMapper.rolesByUsersToDomain(source).get(userRoles.userId) as UserAcl;
    }

    /**
     * Replaces user roles
     *
     * @param params.clientTx Transaction client
     * @param params.userId User identifier
     * @param params.roles User roles
     * @param params.scope Administrative scope
     * @returns User ACL data
     */
    async replace({ clientTx, ...userRoles }: UserRolesWriteParams<Transaction>) {
        const source = await this.dependencies.userRolesService.replace({
            clientTx,
            userId: userRoles.userId,
            userRoles: this.dependencies.userRolesMapper.rolesToPersistence(userRoles)
        });
        return this.dependencies.userRolesMapper.rolesByUsersToDomain(source).get(userRoles.userId) as UserAcl;
    }
}
