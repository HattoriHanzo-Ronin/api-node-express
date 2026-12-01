import type UsersModel from "../../models/users-model.js";

export type UsersServiceDependencies<Transaction> = {
    usersModel: UsersModel<Transaction>;
    entityError: (error: unknown) => void;
};
