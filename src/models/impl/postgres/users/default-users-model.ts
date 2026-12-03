import type { ITask } from "pg-promise";
import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";
import usersColumns from "./columns.js";
import type {
    InsertUserParams,
    PasswordCheckResult,
    UpdateUserParams,
    UserAuthentication,
    UserBasicInfo,
    UserCredentials,
    DeleteUserParams,
    UserId,
    UserPasswordCheck
} from "../../../../types/users/users-model.js";

const { basicInfo, authentication, insert, update } = usersColumns;

/**
 * Default PostgreSQL users model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultUsersModel {
    private static readonly CLIENT = PostgresClient.getClient();

    /**
     * Returns all users
     *
     * @returns List of users
     */
    static async getAll() {
        return DefaultUsersModel.CLIENT.any<UserBasicInfo>(`select ${basicInfo.names} from users`);
    }

    /**
     * Returns a user by identifier
     *
     * @param params.id User identifier
     * @returns User data
     */
    static async getById({ id }: UserId) {
        return DefaultUsersModel.CLIENT.oneOrNone<UserBasicInfo>(`select ${basicInfo.names} from users where id = $1`, [
            id
        ]);
    }

    /**
     * Authenticates a user
     *
     * @param params.username Username
     * @param params.password Password
     * @returns User data
     */
    static async authenticate({ username, password }: UserCredentials) {
        return DefaultUsersModel.CLIENT.oneOrNone<UserAuthentication>(
            `select ${authentication.names} from users
             where username = $1 and password = crypt($2, password)`,
            [username, password]
        );
    }

    /**
     * Checks a user's password
     *
     * @param params.id User identifier
     * @param params.password User password
     * @returns Password check result
     */
    static async checkPassword({ id, password }: UserPasswordCheck) {
        return DefaultUsersModel.CLIENT.oneOrNone<PasswordCheckResult>(
            "select true from users where id = $1 and password = crypt($2, password)",
            [id, password]
        );
    }

    /**
     * Inserts a user
     *
     * @param params.clientTx Transaction client
     * @param params.user User data
     * @returns Inserted user data
     */
    static async insert({ clientTx, user }: InsertUserParams<ITask<unknown>>) {
        return clientTx.one<UserBasicInfo>(
            PostgresClient.helpers().insert(user, insert) + ` returning ${basicInfo.names}`
        );
    }

    /**
     * Updates a user
     *
     * @param params.clientTx Transaction client
     * @param params.id User identifier
     * @param params.data User data
     * @returns Updated user data
     */
    static async update({ clientTx, id, data }: UpdateUserParams<ITask<unknown>>) {
        return clientTx.oneOrNone<UserBasicInfo>(
            PostgresClient.helpers().update(data, update) + ` where id = $1 returning ${basicInfo.names}`,
            [id]
        );
    }

    /**
     * Deletes a user
     *
     * @param params.id User identifier
     * @param [params.clientTx] Transaction client
     * @returns Deleted user identifier
     */
    static async delete({ id, clientTx }: DeleteUserParams<ITask<unknown>>) {
        return (clientTx ?? DefaultUsersModel.CLIENT).oneOrNone<UserId>(
            "delete from users where id = $1 returning id",
            [id]
        );
    }
}
