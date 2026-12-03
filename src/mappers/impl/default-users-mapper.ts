import type {
    MappedUser,
    MappedUserIdentity,
    UserIdentityMapperParams,
    UserMapperParams,
    UsersMapperParams
} from "../../types/users/users-mapper.js";

/**
 * Default users mapper
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultUsersMapper {
    /**
     * Maps persisted user data to the domain representation
     *
     * @param params.source Persisted user data
     * @param params.acl User ACL data
     * @returns User domain representation
     */
    static userToDomain(params: UserMapperParams): MappedUser;

    /**
     * Maps a persisted user identity to the domain representation
     *
     * @param params.source Persisted user identity
     * @param params.acl User ACL data
     * @returns Domain user identity
     */
    static userToDomain(params: UserIdentityMapperParams): MappedUserIdentity;
    static userToDomain({ source, acl }: UserMapperParams | UserIdentityMapperParams) {
        return { ...source, ...acl };
    }

    /**
     * Maps multiple persisted users to domain representations
     *
     * @param params.users Persisted users
     * @param params.aclByUser User ACL data by identifier
     * @returns User domain representations
     */
    static usersToDomain({ users, aclByUser }: UsersMapperParams) {
        return users.map((user) => DefaultUsersMapper.userToDomain({ source: user, acl: aclByUser.get(user.id) }));
    }
}
