import type { FtpQueuePersistenceParams } from "../../types/ftp-operations/ftp-operations-service.js";
import type FtpOperationsFacade from "../ftp-operations-facade.js";
import type { FtpOperationsFacadeDependencies } from "../../types/ftp-operations/default-ftp-operations-facade.js";
import type {
    FtpOperationId,
    FtpOperationStatusUpdate,
    FtpOperationStatusUpdateTransaction,
    FtpOperationsFilter
} from "../../types/ftp-operations/ftp-operations-model.js";
import type {
    FtpOperationItemStatusUpdate,
    FtpOperationItemDestinationUpdate
} from "../../types/ftp-operations/ftp-operation-items-model.js";
import type {
    FtpOperationCreate,
    FtpMoveDeleteTransition,
    FtpMoveSplit
} from "../../types/ftp-operations/ftp-operations-facade.js";

import ApiError from "../../utils/error/api-error.js";
import API_ERROR from "../../config/errors.js";
import { FTP_OPERATION_STATUS, FTP_OPERATION_TYPE } from "../../config/constants.js";

/**
 * Default FTP operations facade
 *
 * @author HattoriHanzo-Ronin
 */
export default class DefaultFtpOperationsFacade<Transaction> implements FtpOperationsFacade<Transaction> {
    constructor(private readonly dependencies: FtpOperationsFacadeDependencies<Transaction>) {}

    /**
     * Persists an operation in the queue
     *
     * @param params.userId User identifier
     * @param params.type Operation type
     * @param params.persist Persistence callback
     * @returns Persisted operation data
     */
    async persistQueued<Result>(params: FtpQueuePersistenceParams<Result>) {
        return this.dependencies.ftpOperationsService.persistQueued(params);
    }

    /**
     * Returns an operation with its items
     *
     * @param params.id Operation identifier
     * @returns Operation with its items or null
     */
    async getById({ id }: FtpOperationId) {
        const operation = await this.dependencies.ftpOperationsService.getById({ id });
        if (!operation) {
            return null;
        }

        const items = await this.dependencies.ftpOperationItemsService.getByOperation({ operation_id: operation.id });
        return this.dependencies.ftpOperationsMapper.toDomain({ operation, items });
    }

    /**
     * Returns operations and their items matching the filters
     *
     * @param [params.statuses] Operation statuses
     * @param [params.parentId] Parent operation identifier
     * @param [params.userId] User identifier
     * @param [params.orderBy] Order column
     * @returns Matching operations with their items
     */
    async getAll({ statuses, parentId, userId, orderBy }: FtpOperationsFilter) {
        const operations = await this.dependencies.ftpOperationsService.getAll({ statuses, parentId, userId, orderBy });
        return Promise.all(
            operations.map(async (operation) => {
                const items = await this.dependencies.ftpOperationItemsService.getByOperation({
                    operation_id: operation.id
                });
                return this.dependencies.ftpOperationsMapper.toDomain({ operation, items });
            })
        );
    }

    /**
     * Creates an operation
     *
     * @param params.clientTx Transaction
     * @param params.operation Operation data
     * @param [params.items] Operation items
     * @returns Created operation and its items
     */
    async create({
        clientTx,
        operation: { parent_id, user_id, type, queued },
        items
    }: FtpOperationCreate<Transaction>) {
        const insertedOperation = await this.dependencies.ftpOperationsService.insert({
            clientTx,
            operation: { parent_id: parent_id ?? null, user_id, type, ...(queued && { queued }) }
        });
        if (!items) {
            return { id: insertedOperation.id, parent_id: parent_id ?? null, items: [] };
        }

        const itemsData = this.dependencies.ftpOperationsMapper.toPersistence({
            operationId: insertedOperation.id,
            items
        });
        const insertedItems = await this.dependencies.ftpOperationItemsService.insertMany({
            clientTx,
            items: itemsData
        });
        return {
            id: insertedOperation.id,
            parent_id: parent_id ?? null,
            items: insertedItems
        };
    }

    /**
     * Moves the cross-volume items into one child MOVE
     *
     * @param params.clientTx Transaction
     * @param params.sourceId Original MOVE identifier
     * @param params.userId User identifier
     * @param params.itemIds Item identifiers
     * @returns Created MOVE and COPY operations
     */
    async splitMove({ clientTx, sourceId, userId, itemIds }: FtpMoveSplit<Transaction>) {
        const move = await this.create({
            clientTx,
            operation: { parent_id: sourceId, user_id: userId, type: FTP_OPERATION_TYPE.move }
        });
        const count = await this.dependencies.ftpOperationItemsService.transfer({
            clientTx,
            sourceId,
            destinationId: move.id,
            itemIds
        });
        ApiError.handle([
            {
                condition: count !== itemIds.length,
                message: "No se pudieron preparar los elementos del movimiento",
                apiError: API_ERROR.ftpMoveFailed
            }
        ]);
        const copy = await this.create({
            clientTx,
            operation: { parent_id: move.id, user_id: userId, type: FTP_OPERATION_TYPE.copy }
        });
        return { move, copy };
    }

    /**
     * Completes COPY and prepares its DELETE operation
     *
     * @param params.clientTx Transaction
     * @param params.parentId MOVE identifier
     * @param params.copyId COPY identifier
     * @param params.userId User identifier
     * @returns Created DELETE operation
     */
    async startMoveDelete({ clientTx, parentId, copyId, userId }: FtpMoveDeleteTransition<Transaction>) {
        await this.dependencies.ftpOperationsService.updateStatusInTransaction({
            clientTx,
            id: copyId,
            status: FTP_OPERATION_STATUS.completed
        });
        await this.dependencies.ftpOperationItemsService.reset({ clientTx, operation_id: parentId });
        return this.create({
            clientTx,
            operation: { parent_id: parentId, user_id: userId, type: FTP_OPERATION_TYPE.delete }
        });
    }

    /**
     * Updates an operation status within an existing transaction
     *
     * @param params.clientTx Transaction
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation identifier
     */
    async updateStatusInTransaction(params: FtpOperationStatusUpdateTransaction<Transaction>) {
        return this.dependencies.ftpOperationsService.updateStatusInTransaction(params);
    }

    /**
     * Updates an operation status
     *
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation identifier or null
     */
    async updateStatus({ id, status }: FtpOperationStatusUpdate) {
        return this.dependencies.ftpOperationsService.updateStatus({ id, status });
    }

    /**
     * Updates an item status
     *
     * @param params.id Item identifier
     * @param params.status Item status
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item or null
     */
    async updateItemStatus(params: FtpOperationItemStatusUpdate<Transaction>) {
        return this.dependencies.ftpOperationItemsService.updateStatus(params);
    }

    /**
     * Updates an item destination and optionally its status
     *
     * @param params.id Item identifier
     * @param params.destination_path Destination path
     * @param [params.status] Item status to save with the destination
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item identifier or null
     */
    async updateItemDestination(params: FtpOperationItemDestinationUpdate<Transaction>) {
        return this.dependencies.ftpOperationItemsService.updateDestination(params);
    }
}
