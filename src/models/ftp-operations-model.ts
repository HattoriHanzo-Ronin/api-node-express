import type {
    FtpOperation,
    FtpOperationId,
    FtpOperationInsert,
    FtpOperationStatusUpdate,
    FtpOperationStatusUpdateTransaction,
    FtpOperationsFilter
} from "../types/ftp-operations/ftp-operations-model.js";

/**
 * FTP operations model contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface FtpOperationsModel<Transaction> {
    /**
     * Returns an operation by its identifier
     *
     * @param params.id Operation identifier
     * @returns Operation or null
     */
    getById(params: FtpOperationId): Promise<FtpOperation | null>;

    /**
     * Returns operations matching the filters
     *
     * @param [params.statuses] Operation statuses
     * @param [params.parentId] Parent operation identifier
     * @param [params.userId] User identifier
     * @param [params.orderBy] Order column
     * @returns Matching operations
     */
    getAll(params: FtpOperationsFilter): Promise<FtpOperation[]>;

    /**
     * Inserts an operation
     *
     * @param params.clientTx Transaction
     * @param params.operation Operation data
     * @returns Inserted operation identifier
     */
    insert(params: FtpOperationInsert<Transaction>): Promise<FtpOperationId>;

    /**
     * Updates an operation status
     *
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation identifier or null
     */
    updateStatus(params: FtpOperationStatusUpdate): Promise<FtpOperationId | null>;

    /**
     * Updates an operation status within a transaction
     *
     * @param params.clientTx Transaction
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation identifier
     */
    updateStatusInTransaction(params: FtpOperationStatusUpdateTransaction<Transaction>): Promise<FtpOperationId>;
}
