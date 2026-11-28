import type {
    FtpOperationId,
    FtpOperationStatusUpdate,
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

export default interface FtpOperationsFacade<Transaction> {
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
     * @param params.statuses Operation statuses
     * @param params.parentId Parent operation identifier
     * @param params.userId User identifier
     * @param params.orderBy Order column
     * @returns Matching operations with their items
     */
    getAll(params: FtpOperationsFilter): Promise<FtpOperationDetails[]>;

    /**
     * Creates an operation
     *
     * @param params.clientTx Transaction
     * @param params.operation Operation data
     * @param params.items Operation items
     * @returns Created operation
     */
    create(params: FtpOperationCreate<Transaction>): Promise<FtpOperationCreated>;

    /**
     * Separates the remaining MOVE items into a compound operation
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
     * @returns Updated operation or null
     */
    updateStatus(params: FtpOperationStatusUpdate): Promise<FtpOperationId | null>;

    /**
     * Updates an item status
     *
     * @param params.id Item identifier
     * @param params.status Item status
     * @returns Updated item or null
     */
    updateItemStatus(params: FtpOperationItemStatusUpdate): Promise<FtpOperationItemId | null>;

    /**
     * Updates an item destination
     *
     * @param params.id Item identifier
     * @param params.destination_path Destination path
     * @returns Updated item identifier or null
     */
    updateItemDestination(params: FtpOperationItemDestinationUpdate): Promise<FtpOperationItemId | null>;
}
