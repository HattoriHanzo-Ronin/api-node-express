import type UsersService from "../users-service.js";
import type { UsersServiceDependencies } from "../../types/users/default-users-service.js";
import type {
    InsertUserParams,
    UpdateUserParams,
    UserCredentials,
    DeleteUserParams,
    UserId,
    UserPasswordCheck
} from "../../types/users/users-model.js";
import ApiError from "../../utils/error/api-error.js";
import ValidateUtils from "../../utils/validate-utils.js";
import API_ERROR from "../../config/errors.js";
import LOG_EVENT from "../../config/log-events.js";
import Logger from "../../utils/logger/logger.js";

const { userNotFound, userInvalidCredentials, userIncorrectPassword, userEmptyUpdate } = API_ERROR;

/**
 * Default users service
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultUsersService<Transaction> implements UsersService<Transaction> {
    private static readonly LOGGER = Logger.getLogger(DefaultUsersService);

    constructor(private readonly dependencies: UsersServiceDependencies<Transaction>) {}

    /**
     * Returns all users
     *
     * @returns List of users data
     */
    async getAll() {
        return this.dependencies.usersModel.getAll();
    }

    /**
     * Returns a user by identifier
     *
     * @param params.id User identifier
     * @returns User data
     */
    async getById({ id }: UserId) {
        const result = await this.dependencies.usersModel.getById({ id });
        ApiError.handle([
            {
                condition: !result,
                message: "El usuario no existe",
                status: 404,
                apiError: userNotFound
            }
        ]);

        return result!;
    }

    /**
     * Authenticates a user
     *
     * @param params.username Username
     * @param params.password Password
     * @returns Authenticated user data
     */
    async authenticate({ username, password }: UserCredentials) {
        const result = await this.dependencies.usersModel.authenticate({ username, password });
        ApiError.handle([
            {
                condition: !result || !result.active,
                execute: () => {
                    DefaultUsersService.LOGGER.info({ event: LOG_EVENT.authLoginFailed, message: "Login failed" });
                },
                message: "Usuario o contraseña incorrectos",
                status: 401,
                apiError: userInvalidCredentials
            }
        ]);

        return result!;
    }

    /**
     * Checks a user's password
     *
     * @param params.id User identifier
     * @param params.password User password
     */
    async checkPassword({ id, password }: UserPasswordCheck) {
        const result = await this.dependencies.usersModel.checkPassword({ id, password });
        ApiError.handle([
            {
                condition: !result,
                message: "Contraseña incorrecta",
                status: 401,
                apiError: userIncorrectPassword
            }
        ]);
    }

    /**
     * Creates a user
     *
     * @param params.clientTx Transaction client
     * @param params.user User data
     * @returns Created user data
     */
    async create({ clientTx, user }: InsertUserParams<Transaction>) {
        try {
            return await this.dependencies.usersModel.insert({ clientTx, user });
        } catch (err) {
            this.dependencies.entityError(err);
            throw err;
        }
    }

    /**
     * Updates a user
     *
     * @param params.clientTx Transaction client
     * @param params.id User identifier
     * @param params.data User data
     * @returns Updated user data
     */
    async update({ clientTx, id, data }: UpdateUserParams<Transaction>) {
        try {
            ValidateUtils.validateNotEmptyObject(data, userEmptyUpdate);
            return await this.dependencies.usersModel.update({ clientTx, id, data });
        } catch (err) {
            this.dependencies.entityError(err);
            throw err;
        }
    }

    /**
     * Deletes a user
     *
     * @param params.id User identifier
     * @param [params.clientTx] Transaction client
     * @returns Deleted user identifier or null
     */
    async delete(params: DeleteUserParams<Transaction>) {
        return this.dependencies.usersModel.delete(params);
    }
}
