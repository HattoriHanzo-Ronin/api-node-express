import type { UserRolesWriteParams } from "../../types/user-roles/user-roles-facade.js";
import type { AuthUserParams } from "../../types/auth/auth-facade.js";
import type {
    AllowedManageParams,
    FilterAclParams,
    ForbiddenParams,
    UsersFacadeDependencies
} from "../../types/users/default-users-facade.js";
import type UsersFacade from "../users-facade.js";
import type {
    ChangePasswordParams,
    CreateUserParams,
    GetUserParams,
    GetUserWithoutAuthParams,
    UpdatedUserResponse,
    UpdateUserParams,
    UserResponse
} from "../../types/users/users-facade.js";
import type { UserCredentials } from "../../types/users/users-model.js";
import type { MappedUser } from "../../types/users/users-mapper.js";
import type { Role } from "../../types/user-roles/user-roles-model.js";
import ApiError from "../../utils/error/api-error.js";
import { SOCKET_ENTITY, USER_ROLE } from "../../config/constants.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";

const { admin } = USER_ROLE;
const { users: usersEntity } = SOCKET_ENTITY;
const { userNotFound, aclPermissionDenied } = API_ERROR;

/**
 * Users facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultUsersFacade<Transaction> implements UsersFacade {
    private static readonly LOGGER = Logger.getLogger(DefaultUsersFacade);

    constructor(private readonly dependencies: UsersFacadeDependencies<Transaction>) {}

    /**
     * Returns all users accessible by the authenticated user
     *
     * @param {AuthUserParams["authUser"]} params.authUser Authenticated user
     * @returns User collection
     */
    async getAll({ authUser }: AuthUserParams) {
        const [versionResult, result] = await Promise.all([
            this.dependencies.dataVersionsFacade.getById({ id: usersEntity }),
            this.dependencies.usersService.getAll()
        ]);
        const { version } = versionResult;
        const aclByUser = await this.dependencies.userRolesFacade.getByUsers({ usersId: result.map(({ id }) => id) });
        const users = this.dependencies.usersMapper.usersToDomain({ users: result, aclByUser });
        const data = users
            .filter(({ roles }) => this.allowedManage({ authUser, userRoles: roles }))
            .map((user) => this.filterAcl({ authUser, source: user }));
        return { version, data };
    }

    /**
     * Returns a user by identifier
     *
     * @param params.id User identifier
     * @returns User data with roles and scope
     */
    async getById(params: GetUserWithoutAuthParams): Promise<MappedUser>;

    /**
     * Returns a user by identifier
     *
     * @param {GetUserParams["authUser"]} [params.authUser] Authenticated user
     * @param params.id User identifier
     * @returns User data visible to the authenticated user
     */
    async getById(params: GetUserParams): Promise<UserResponse>;
    async getById({ authUser, id }: GetUserParams): Promise<UserResponse> {
        const result = await this.dependencies.usersService.getById({ id });
        const aclByUser = await this.dependencies.userRolesFacade.getByUsers({ usersId: [id] });
        const user = this.dependencies.usersMapper.userToDomain({ source: result, acl: aclByUser.get(id) });
        ApiError.handle([
            {
                condition: Boolean(authUser && !this.allowedManage({ authUser, userRoles: user.roles })),
                execute: () => {
                    DefaultUsersFacade.LOGGER.warn({
                        event: LOG_EVENT.authorizationDenied,
                        message: "Authenticated user attempted to access a user outside their scope",
                        context: `User: ${authUser?.id}\nOperation: view user`
                    });
                },
                message: "El usuario no existe",
                status: 404,
                apiError: userNotFound
            }
        ]);
        if (!authUser) {
            return user;
        }

        return this.filterAcl({ authUser, source: user });
    }

    /**
     * Returns an authenticated user
     *
     * @param params.username Username
     * @param params.password User password
     * @returns Authenticated user
     */
    async authenticate({ username, password }: UserCredentials) {
        const { id } = await this.dependencies.usersService.authenticate({ username, password });
        const aclByUser = await this.dependencies.userRolesFacade.getByUsers({ usersId: [id] });
        return this.dependencies.usersMapper.userToDomain({ source: { id, username }, acl: aclByUser.get(id) });
    }

    /**
     * Creates a user
     *
     * @param {CreateUserParams["authUser"]} params.authUser Authenticated user
     * @param params.user User data
     * @returns Created user
     */
    async create({ authUser, user }: CreateUserParams) {
        const { roles, scope: userScope, ...newUser } = user;
        let userRoles = roles;
        const { scope: authScope } = authUser;
        const superAdmin = authScope!.includes(admin);
        if (!superAdmin) {
            this.forbiddenError({ authUser, condition: userRoles || userScope });
            userRoles = authScope!;
        }

        const { result, versions } = await this.dependencies.tx(async (clientTx) => {
            const result = await this.dependencies.usersService.create({ clientTx, user: newUser });
            const acl = await this.dependencies.userRolesFacade.createMany({
                clientTx,
                userId: result.id,
                roles: userRoles,
                scope: userScope
            } as UserRolesWriteParams<Transaction>);
            const createdUser = this.dependencies.usersMapper.userToDomain({ source: result, acl });
            const versions = await this.dependencies.dataVersionsFacade.getChanged({ clientTx });
            return { result: this.filterAcl({ authUser, source: createdUser }), versions };
        });
        this.dependencies.socketSessionsFacade.notify({ versions });
        DefaultUsersFacade.LOGGER.info({
            event: LOG_EVENT.userOperationCompleted,
            message: "User created",
            context: `User: ${authUser.id}\nAffected user: ${result.id}\nOperation: create`
        });
        return result;
    }

    /**
     * Updates a user
     *
     * @param {UpdateUserParams["authUser"]} params.authUser Authenticated user
     * @param params.data User data to update
     * @param params.changePassword Whether the current password challenge was validated
     * @returns Updated user
     */
    async update({ authUser, data, changePassword = false }: UpdateUserParams) {
        let userRoles: Role[];
        let userScope: Role[] | undefined;
        const { id: updatedUserId, roles: updatedUserRoles, scope: updatedUserScope, ...newData } = data;
        const { id: authUserId, roles: authUserRoles, scope: authUserScope } = authUser;
        const { active, password } = newData;
        const isAdmin = authUserRoles.some((role) => role === admin);
        const superAdmin = authUserScope?.includes(admin);
        const isSelf = authUserId === updatedUserId;
        const updatesActive = active != null;
        const user = await this.dependencies.usersService.getById({ id: updatedUserId });
        if (isAdmin) {
            const aclByUser = await this.dependencies.userRolesFacade.getByUsers({ usersId: [updatedUserId] });
            const { roles: tempRoles, scope: tempScope } = this.dependencies.usersMapper.userToDomain({
                source: user,
                acl: aclByUser.get(updatedUserId)
            });
            userRoles = tempRoles;
            userScope = tempScope;
        }

        ApiError.handle([
            {
                condition: !isAdmin,
                execute: () => {
                    this.forbiddenError({
                        authUser,
                        condition:
                            updatedUserRoles ||
                            updatedUserScope ||
                            updatesActive ||
                            !isSelf ||
                            (password && !changePassword)
                    });
                }
            },
            {
                condition: isAdmin,
                execute: () => {
                    this.forbiddenError({
                        authUser,
                        condition: isSelf && (updatesActive || (password && !changePassword))
                    });
                    ApiError.handle([
                        {
                            condition: !superAdmin,
                            execute: () => {
                                this.forbiddenError({
                                    authUser,
                                    condition:
                                        updatedUserRoles ||
                                        updatedUserScope ||
                                        !this.allowedManage({ authUser, userRoles })
                                });
                            }
                        },
                        {
                            condition: Boolean(superAdmin),
                            execute: () => {
                                const wouldLoseAdminScope =
                                    userScope &&
                                    userScope.includes(admin) &&
                                    updatedUserScope &&
                                    !updatedUserScope.includes(admin);
                                const wouldLoseAdminRole =
                                    isSelf &&
                                    userRoles.includes(admin) &&
                                    updatedUserRoles &&
                                    !updatedUserRoles.some((role) => role === admin);
                                this.forbiddenError({ authUser, condition: wouldLoseAdminScope || wouldLoseAdminRole });
                            }
                        }
                    ]);
                }
            }
        ]);
        const { result, versions } = await this.dependencies.tx(async (clientTx) => {
            const onlyUpdateAcl = Object.keys(newData).length === 0 && superAdmin;
            const result = onlyUpdateAcl
                ? user
                : await this.dependencies.usersService.update({ clientTx, id: updatedUserId, data: newData });
            let response: UpdatedUserResponse = result;
            if (!isAdmin) {
                const { username } = result!;
                response = { username };
            }

            if (isAdmin && superAdmin) {
                response = { ...result, roles: userRoles, scope: userScope };
                const isUpdatedRoles =
                    updatedUserRoles &&
                    (updatedUserRoles.length !== userRoles.length ||
                        !userRoles.every((role) => {
                            return updatedUserRoles.some((updatedRole) => updatedRole === role);
                        }));
                const currentUserScope = userScope ?? [];
                const isUpdatedScope =
                    updatedUserScope &&
                    (updatedUserScope.length !== currentUserScope.length ||
                        !currentUserScope.every((scope) => updatedUserScope.includes(scope)));
                if (isUpdatedRoles || isUpdatedScope) {
                    const acl = await this.dependencies.userRolesFacade.replace({
                        clientTx,
                        userId: updatedUserId,
                        roles: updatedUserRoles ?? userRoles,
                        scope: updatedUserScope ?? userScope
                    } as UserRolesWriteParams<Transaction>);
                    response = this.dependencies.usersMapper.userToDomain({ source: result!, acl });
                }
            }

            const versions = await this.dependencies.dataVersionsFacade.getChanged({ clientTx });
            return { result: response, versions };
        });
        this.dependencies.socketSessionsFacade.notify({ versions });
        DefaultUsersFacade.LOGGER.info({
            event: LOG_EVENT.userOperationCompleted,
            message: "User updated",
            context: `User: ${authUser.id}\nAffected user: ${updatedUserId}\nOperation: ${changePassword ? "change password" : "update"}`
        });
        return result;
    }

    /**
     * Changes the authenticated user's password
     *
     * @param {ChangePasswordParams["authUser"]} params.authUser Authenticated user
     * @param params.currentPassword Current password
     * @param params.newPassword New password
     */
    async changePassword({ authUser, currentPassword, newPassword }: ChangePasswordParams) {
        const { id } = authUser;
        await this.dependencies.usersService.checkPassword({ id, password: currentPassword });
        await this.update({ authUser, data: { id, password: newPassword }, changePassword: true });
    }

    /**
     * Deletes a user
     *
     * @param {GetUserParams["authUser"]} [params.authUser] Authenticated user
     * @param params.id User identifier
     * @returns User identifier
     */
    async delete({ authUser, id }: GetUserParams) {
        await this.getById({ authUser, id });
        const { result, versions } = await this.dependencies.tx(async (clientTx) => {
            const result = await this.dependencies.usersService.delete({ id, clientTx });
            const versions = result === null ? {} : await this.dependencies.dataVersionsFacade.getChanged({ clientTx });
            return { result, versions };
        });
        if (result !== null) {
            this.dependencies.socketSessionsFacade.notify({ versions });
            DefaultUsersFacade.LOGGER.info({
                event: LOG_EVENT.userOperationCompleted,
                message: "User deleted",
                context: `${authUser ? `User: ${authUser.id}\n` : ""}Affected user: ${id}\nOperation: delete`
            });
        }

        return result ?? { id };
    }

    private allowedManage({ authUser, userRoles }: AllowedManageParams): boolean {
        return authUser.scope!.includes(admin) || userRoles.every((role) => authUser.scope!.includes(role));
    }

    private filterAcl({ authUser, source }: FilterAclParams): UserResponse {
        const canSeeAcl = !authUser || authUser.scope?.includes(admin);
        if (canSeeAcl) {
            return source;
        }

        const result = { ...source };
        delete result.roles;
        delete result.scope;
        return result;
    }

    private forbiddenError({ authUser, condition }: ForbiddenParams): void {
        ApiError.handle([
            {
                condition: Boolean(condition),
                execute: () => {
                    DefaultUsersFacade.LOGGER.warn({
                        event: LOG_EVENT.authorizationDenied,
                        message: "Authenticated user attempted a restricted user management operation",
                        context: `User: ${authUser.id}\nOperation: user management`
                    });
                },
                message: "No tiene permisos para realizar esa acción",
                status: 403,
                apiError: aclPermissionDenied
            }
        ]);
    }
}
