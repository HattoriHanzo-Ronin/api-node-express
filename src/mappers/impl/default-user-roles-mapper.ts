import type { UserAcl, UserRolesMapperParams } from "../../types/user-roles/user-roles-mapper.js";
import type { Role, UserRole } from "../../types/user-roles/user-roles-model.js";
import { USER_ROLE } from "../../config/constants.js";

const { admin } = USER_ROLE;

/**
 * Default user roles mapper
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultUserRolesMapper {
    /**
     * Maps persistence roles to ACL data by user
     *
     * @param source Persistence roles
     * @returns User ACL data
     */
    static rolesByUsersToDomain(source: UserRole[]): Map<string, UserAcl> {
        const aclByUser = new Map<string, UserAcl>();
        for (const { user_id: userId, role, scope } of source) {
            const acl = aclByUser.get(userId);
            if (role === admin) {
                aclByUser.set(userId, { roles: [...(acl?.roles ?? []), role], scope: scope.split(",") as Role[] });
                continue;
            }

            if (acl) {
                acl.roles.push(role);
                continue;
            }

            aclByUser.set(userId, { roles: [role] });
        }
        return aclByUser;
    }

    /**
     * Maps roles to persistence rows
     *
     * @param params.userId User identifier
     * @param params.roles User roles
     * @param params.scope Administrative scope
     * @returns Persistence role assignments
     */
    static rolesToPersistence({ userId, roles, scope }: UserRolesMapperParams): UserRole[] | undefined {
        if (!roles) {
            return undefined;
        }

        if (scope === undefined) {
            return roles.map((role) => ({ user_id: userId, role, scope: null }));
        }

        const serializedScope = scope.join(",");
        return roles.map((role) => {
            if (role === admin) {
                return { user_id: userId, role, scope: serializedScope };
            }

            return { user_id: userId, role, scope: null };
        });
    }
}
