import type ConnectionsModel from "../../models/connections-model.js";

export type ConnectionsServiceDependencies<Transaction> = {
    connectionsModel: ConnectionsModel<Transaction>;
    entityError: (error: unknown) => void;
};
