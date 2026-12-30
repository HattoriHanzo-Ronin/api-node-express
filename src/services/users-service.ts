import type {
    InsertUserParams,
    UpdateUserParams,
    UserAuthentication,
    UserBasicInfo,
    UserCredentials,
    DeleteUserParams,
    UserId,
    UserPasswordCheck
} from "../types/users/users-model.js";

/**
 * Users service contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface UsersService<Transaction> {
    /**
     * Returns all users
     *
     * @returns List of users data
     */
    getAll(): Promise<UserBasicInfo[]>;

    /**
     * Returns a user by identifier
     *
     * @param params.id User identifier
     * @returns User data
     */
    getById(params: UserId): Promise<UserBasicInfo>;

    /**
     * Authenticates a user
     *
     * @param params.username Username
     * @param params.password Password
     * @returns Authenticated user data
     */
    authenticate(params: UserCredentials): Promise<UserAuthentication>;

    /**
     * Checks a user's password
     *
     * @param params.id User identifier
     * @param params.password User password
     */
    checkPassword(params: UserPasswordCheck): Promise<void>;

    /**
     * Creates a user
     *
     * @param params.clientTx Transaction client
     * @param params.user User data
     * @returns Created user data
     */
    create(params: InsertUserParams<Transaction>): Promise<UserBasicInfo>;

    /**
     * Updates a user
     *
     * @param params.clientTx Transaction client
     * @param params.id User identifier
     * @param params.data User data
     * @returns Updated user data
     */
    update(params: UpdateUserParams<Transaction>): Promise<UserBasicInfo | null>;

    /**
     * Deletes a user
     *
     * @param params.id User identifier
     * @param [params.clientTx] Transaction client
     * @returns Deleted user identifier or null
     */
    delete(params: DeleteUserParams<Transaction>): Promise<UserId | null>;
}
