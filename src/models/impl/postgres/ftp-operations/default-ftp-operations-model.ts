import type { ITask } from "pg-promise";
import PostgresDbUtils from "../../../../utils/postgres-db-utils.js";
import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";
import { FTP_OPERATIONS_COLUMNS } from "./columns.js";
import type {
    FtpOperation,
    FtpOperationId,
    FtpOperationInsert,
    FtpOperationStatusUpdate,
    FtpOperationStatusUpdateTransaction,
    FtpOperationsFilter
} from "../../../../types/ftp-operations/ftp-operations-model.js";

/**
 * Default PostgreSQL FTP operations model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultFtpOperationsModel {
    private static readonly CLIENT = PostgresClient.getClient();

    static async getById({ id }: FtpOperationId): Promise<FtpOperation | null> {
        return DefaultFtpOperationsModel.CLIENT.oneOrNone<FtpOperation>("select * from ftp_operations where id = $1", [
            id
        ]);
    }

    static async getAll({
        statuses,
        parentId,
        userId,
        orderBy = "created_at"
    }: FtpOperationsFilter): Promise<FtpOperation[]> {
        const { where, values } = PostgresDbUtils.buildWhere({
            status: statuses,
            parent_id: parentId,
            user_id: userId
        });
        return DefaultFtpOperationsModel.CLIENT.any<FtpOperation>(
            `select * from ftp_operations${where ? ` ${where}` : ""} order by $${values.length + 1}:name`,
            [...values, orderBy]
        );
    }

    static async insert({ clientTx, operation }: FtpOperationInsert<ITask<unknown>>): Promise<FtpOperationId> {
        return clientTx.one<FtpOperationId>(
            PostgresClient.helpers().insert(operation, FTP_OPERATIONS_COLUMNS.insert) + " returning id"
        );
    }

    static async updateStatusInTransaction({
        clientTx,
        id,
        status
    }: FtpOperationStatusUpdateTransaction<ITask<unknown>>): Promise<FtpOperationId> {
        return clientTx.one<FtpOperationId>("update ftp_operations set status = $2 where id = $1 returning id", [
            id,
            status
        ]);
    }

    static async updateStatus({ id, status }: FtpOperationStatusUpdate): Promise<FtpOperationId | null> {
        return DefaultFtpOperationsModel.CLIENT.oneOrNone<FtpOperationId>(
            "update ftp_operations set status = $2 where id = $1 returning id",
            [id, status]
        );
    }
}
