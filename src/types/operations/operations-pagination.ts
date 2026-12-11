export type OperationPagination = { page: number; pageSize: number };

export type OperationsPage<Operation> = OperationPagination & { data: Operation[]; hasMore: boolean };
