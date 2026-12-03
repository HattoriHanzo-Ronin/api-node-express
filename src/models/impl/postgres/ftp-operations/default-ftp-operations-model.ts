import type { ITask } from "pg-promise";
import { FTP_OPERATION_STATUS } from "../../../../config/constants.js";
import PostgresDbUtils from "../../../../utils/postgres-db-utils.js";
import PostgresClient from "../../../../utils/connection/postgres/postgres-client.js";
import { FTP_OPERATIONS_COLUMNS } from "./columns.js";
import type {
    FtpOperation,
    FtpOperationId,
    FtpOperationInsert,
    FtpOperationStatusUpdate,
    FtpOperationStatusUpdateTransaction,
    FtpOperationsFilter,
    FtpQueueLock
} from "../../../../types/ftp-operations/ftp-operations-model.js";

/**
 * Default PostgreSQL FTP operations model
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultFtpOperationsModel {
    private static readonly CLIENT = PostgresClient.getClient();
    private static readonly UPDATE_STATUS_QUERY = "update ftp_operations set status = $2 where id = $1 returning id";

    /**
     * Returns an operation by its identifier
     *
     * @param params.id Operation identifier
     * @returns Operation or null
     */
    static async getById({ id }: FtpOperationId): Promise<FtpOperation | null> {
        return DefaultFtpOperationsModel.CLIENT.oneOrNone<FtpOperation>("select * from ftp_operations where id = $1", [
            id
        ]);
    }

    /**
     * Returns operations matching the filters
     *
     * @param [params.statuses] Operation statuses
     * @param [params.parentId] Parent operation identifier
     * @param [params.userId] User identifier
     * @param [params.orderBy] Order column
     * @returns Matching operations
     */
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

    /**
     * Inserts an operation
     *
     * @param params.clientTx Transaction
     * @param params.operation Operation data
     * @returns Inserted operation identifier
     */
    static async insert({ clientTx, operation }: FtpOperationInsert<ITask<unknown>>): Promise<FtpOperationId> {
        const { parent_id, user_id, type, queued } = operation;
        if (queued) {
            await DefaultFtpOperationsModel.lockQueue({ clientTx, userId: user_id });
            return clientTx.one<FtpOperationId>(
                `insert into ftp_operations (parent_id, user_id, type, status, queue_position)
                 select $1, $2, $3, $4, ${DefaultFtpOperationsModel.nextQueuePosition(2)} returning id`,
                [parent_id, user_id, type, FTP_OPERATION_STATUS.queued]
            );
        }

        return clientTx.one<FtpOperationId>(
            PostgresClient.helpers().insert({ parent_id, user_id, type }, FTP_OPERATIONS_COLUMNS.insert) +
                " returning id"
        );
    }

    /**
     * Updates an operation status within a transaction
     *
     * @param params.clientTx Transaction
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation identifier
     */
    static async updateStatusInTransaction({
        clientTx,
        id,
        status
    }: FtpOperationStatusUpdateTransaction<ITask<unknown>>): Promise<FtpOperationId> {
        if (status === FTP_OPERATION_STATUS.queued) {
            const { user_id } = await clientTx.one<Pick<FtpOperation, "user_id">>(
                "select user_id from ftp_operations where id = $1",
                [id]
            );
            await DefaultFtpOperationsModel.lockQueue({ clientTx, userId: user_id });
            return clientTx.one<FtpOperationId>(
                `update ftp_operations set status = $2, queue_position = ${DefaultFtpOperationsModel.nextQueuePosition(3)} where id = $1 returning id`,
                [id, status, user_id]
            );
        }

        return clientTx.one<FtpOperationId>(DefaultFtpOperationsModel.UPDATE_STATUS_QUERY, [id, status]);
    }

    /**
     * Updates an operation status
     *
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation identifier or null
     */
    static async updateStatus({ id, status }: FtpOperationStatusUpdate): Promise<FtpOperationId | null> {
        return DefaultFtpOperationsModel.CLIENT.oneOrNone<FtpOperationId>(
            DefaultFtpOperationsModel.UPDATE_STATUS_QUERY,
            [id, status]
        );
    }

    private static nextQueuePosition(userParameter: number): string {
        return `(select coalesce(max(queue_position), 0) + 1 from ftp_operations where user_id = $${userParameter})`;
    }

    private static async lockQueue({ clientTx, userId }: FtpQueueLock<ITask<unknown>>): Promise<void> {
        await clientTx.one("select pg_advisory_xact_lock(hashtextextended($1, 0))", [userId]);
    }
}
