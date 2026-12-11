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

    async persistQueued<Result>(params: FtpQueuePersistenceParams<Result>) {
        return this.dependencies.ftpOperationsService.persistQueued(params);
    }

    async getById({ id }: FtpOperationId) {
        const operation = await this.dependencies.ftpOperationsService.getById({ id });
        if (!operation) {
            return null;
        }

        const items = await this.dependencies.ftpOperationItemsService.getByOperations({ operationIds: [id] });
        return this.dependencies.ftpOperationsMapper.toDomain({ operation, items });
    }

    async getAll(filters: FtpOperationsFilter) {
        const operations = await this.dependencies.ftpOperationsService.getAll(filters);
        if (operations.length === 0) {
            return [];
        }

        const operationIds = operations.map(({ id }) => id);
        const items = await this.dependencies.ftpOperationItemsService.getByOperations({ operationIds });
        const itemsByOperation = Map.groupBy(items, ({ operation_id }) => operation_id);
        return operations.map((operation) => {
            return this.dependencies.ftpOperationsMapper.toDomain({
                operation,
                items: itemsByOperation.get(operation.id) ?? []
            });
        });
    }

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

    async updateStatusInTransaction(params: FtpOperationStatusUpdateTransaction<Transaction>) {
        return this.dependencies.ftpOperationsService.updateStatusInTransaction(params);
    }

    async updateStatus({ id, status }: FtpOperationStatusUpdate) {
        return this.dependencies.ftpOperationsService.updateStatus({ id, status });
    }

    async updateItemStatus(params: FtpOperationItemStatusUpdate<Transaction>) {
        return this.dependencies.ftpOperationItemsService.updateStatus(params);
    }

    async updateItemDestination(params: FtpOperationItemDestinationUpdate<Transaction>) {
        return this.dependencies.ftpOperationItemsService.updateDestination(params);
    }
}
