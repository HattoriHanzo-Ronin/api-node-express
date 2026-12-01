import type { USER_ROLE } from "../../config/constants.js";

export type Role = (typeof USER_ROLE)[keyof typeof USER_ROLE];

export type UserRole = { user_id: string } & (
    | { role: (typeof USER_ROLE)["admin"]; scope: string }
    | { role: Exclude<Role, (typeof USER_ROLE)["admin"]>; scope: null }
);

export type UsersByIdParams = { usersId: string[] };
export type InsertUserRolesParams<Transaction> = { clientTx: Transaction; userRoles: UserRole[] };
export type DeleteUserRolesParams<Transaction> = { clientTx: Transaction; userId: string };
