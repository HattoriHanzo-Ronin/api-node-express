import type { ITask } from "pg-promise";
import type {
    ChangedDataVersionsParams,
    DataVersion,
    DataVersionId,
    DataVersionIds
} from "../../../../types/data-versions/data-versions-model.js";
import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";

/**
 * Default PostgreSQL data versions model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultDataVersionsModel {
    private static readonly CLIENT = PostgresClient.getClient();

    /**
     * Returns a data version by its resource identifier
     *
     * @param params.id Resource identifier
     * @returns Data version
     */
    static async getById({ id }: DataVersionId): Promise<Pick<DataVersion, "version">> {
        return DefaultDataVersionsModel.CLIENT.one<Pick<DataVersion, "version">>(
            "select version from data_versions where id = $1",
            [id]
        );
    }

    /**
     * Returns data versions by their resource identifiers
     *
     * @param params.ids Resource identifiers
     * @returns Data versions
     */
    static async getByIds({ ids }: DataVersionIds): Promise<DataVersion[]> {
        return DefaultDataVersionsModel.CLIENT.any<DataVersion>(
            "select id, version from data_versions where id in ($1:csv)",
            [ids]
        );
    }

    /**
     * Returns the versions written in the current transaction
     * @param params.clientTx Transaction client
     * @returns Changed versions
     */
    static async getChanged({ clientTx }: ChangedDataVersionsParams<ITask<unknown>>): Promise<DataVersion[]> {
        return clientTx.any<DataVersion>(
            "select id, version from data_versions where xmin = pg_current_xact_id_if_assigned()::xid"
        );
    }
}
