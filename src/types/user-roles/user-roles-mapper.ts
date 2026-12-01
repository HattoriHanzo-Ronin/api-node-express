import type { UserRole } from "./user-roles-model.js";

export type UserAcl =
    | { roles: Extract<UserRole, { scope: null }>["role"][]; scope?: never }
    | { roles: UserRole["role"][]; scope: UserRole["role"][] };

export type UserRolesMapperParams = { userId: string } & (UserAcl | { roles?: undefined; scope?: UserAcl["scope"] });
