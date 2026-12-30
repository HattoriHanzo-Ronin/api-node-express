import type { FtpQueuePersistenceParams } from "../types/ftp-operations/ftp-operations-service.js";
import type {
    FtpOperationId,
    FtpOperationStatusUpdate,
    FtpOperationStatusUpdateTransaction,
    FtpOperationsFilter
} from "../types/ftp-operations/ftp-operations-model.js";
import type {
    FtpOperationItemId,
    FtpOperationItemStatusUpdate,
    FtpOperationItemDestinationUpdate
} from "../types/ftp-operations/ftp-operation-items-model.js";
import type { FtpOperationDetails } from "../types/ftp-operations/ftp-operations-mapper.js";
import type {
    FtpOperationCreate,
    FtpOperationCreated,
    FtpMoveDeleteTransition,
    FtpMoveSplit
} from "../types/ftp-operations/ftp-operations-facade.js";

/**
 * FTP operations facade contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface FtpOperationsFacade<Transaction> {
    /**
     * Persists an operation in the queue
     *
     * @param params.userId User identifier
     * @param params.type Operation type
     * @param params.persist Persistence callback
     * @returns Persisted operation data
     */
    persistQueued<Result>(params: FtpQueuePersistenceParams<Result>): Promise<Result>;

    /**
     * Returns an operation with its items
     *
     * @param params.id Operation identifier
     * @returns Operation with its items or null
     */
    getById(params: FtpOperationId): Promise<FtpOperationDetails | null>;

    /**
     * Returns operations and their items matching the filters
     *
     * @param [params.statuses] Operation statuses
     * @param [params.parentId] Parent operation identifier
     * @param [params.userId] User identifier
     * @param [params.orderBy] Order column
     * @returns Matching operations with their items
     */
    getAll(params: FtpOperationsFilter): Promise<FtpOperationDetails[]>;

    /**
     * Creates an operation
     *
     * @param params.clientTx Transaction
     * @param params.operation Operation data
     * @param [params.items] Operation items
     * @returns Created operation and its items
     */
    create(params: FtpOperationCreate<Transaction>): Promise<FtpOperationCreated>;

    /**
     * Moves the cross-volume items into one child MOVE
     *
     * @param params.clientTx Transaction
     * @param params.sourceId Original MOVE identifier
     * @param params.userId User identifier
     * @param params.itemIds Item identifiers
     * @returns Created MOVE and COPY operations
     */
    splitMove(params: FtpMoveSplit<Transaction>): Promise<{ move: FtpOperationCreated; copy: FtpOperationCreated }>;

    /**
     * Completes COPY and prepares its DELETE operation
     *
     * @param params.clientTx Transaction
     * @param params.parentId MOVE identifier
     * @param params.copyId COPY identifier
     * @param params.userId User identifier
     * @returns Created DELETE operation
     */
    startMoveDelete(params: FtpMoveDeleteTransition<Transaction>): Promise<FtpOperationCreated>;

    /**
     * Updates an operation status
     *
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation identifier or null
     */
    updateStatus(params: FtpOperationStatusUpdate): Promise<FtpOperationId | null>;

    /**
     * Updates an operation status within an existing transaction
     *
     * @param params.clientTx Transaction
     * @param params.id Operation identifier
     * @param params.status Operation status
     * @returns Updated operation identifier
     */
    updateStatusInTransaction(params: FtpOperationStatusUpdateTransaction<Transaction>): Promise<FtpOperationId>;

    /**
     * Updates an item status
     *
     * @param params.id Item identifier
     * @param params.status Item status
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item or null
     */
    updateItemStatus(params: FtpOperationItemStatusUpdate<Transaction>): Promise<FtpOperationItemId | null>;

    /**
     * Updates an item destination and optionally its status
     *
     * @param params.id Item identifier
     * @param params.destination_path Destination path
     * @param [params.status] Item status to save with the destination
     * @param [params.clientTx] Transaction for the update
     * @returns Updated item identifier or null
     */
    updateItemDestination(params: FtpOperationItemDestinationUpdate<Transaction>): Promise<FtpOperationItemId | null>;
}
