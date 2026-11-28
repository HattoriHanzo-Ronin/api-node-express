import type {
    FtpOperation,
    FtpOperationId,
    FtpOperationInsert,
    FtpOperationStatusUpdate,
    FtpOperationStatusUpdateTransaction,
    FtpOperationsFilter
} from "../types/ftp-operations/ftp-operations-model.js";

export default interface FtpOperationsService<Transaction> {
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
     * @param params.statuses Operation statuses
     * @param params.parentId Parent operation identifier
     * @param params.userId User identifier
     * @param params.orderBy Order column
     * @returns Matching operations
     */
    getAll(params: FtpOperationsFilter): Promise<FtpOperation[]>;

    /**
     * Inserts an operation
     *
     * @param params.clientTx Transaction
     * @param params.operation Operation data
     * @returns Inserted operation
     */
    insert(params: FtpOperationInsert<Transaction>): Promise<FtpOperationId>;

    /**
     * Updates an operation status
     *
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation or null
     */
    updateStatus(params: FtpOperationStatusUpdate): Promise<FtpOperationId | null>;

    /**
     * Updates an operation status within a transaction
     *
     * @param params.clientTx Transaction
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation
     */
    updateStatusInTransaction(params: FtpOperationStatusUpdateTransaction<Transaction>): Promise<FtpOperationId>;
}
