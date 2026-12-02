import type API_ERROR from "../../config/errors.js";

export type ApiErrorCode = (typeof API_ERROR)[keyof typeof API_ERROR];
export type ErrorDetail = { field?: string; message: string };

export type ApiErrorOptions = {
    message: string;
    details?: ErrorDetail | ErrorDetail[];
    status?: number;
    apiError?: ApiErrorCode;
    cause?: unknown;
    context?: Record<string, unknown>;
};

/**
 * Public error response with an application code, message and optional validation details
 */
export type ApiErrorResponse = {
    code: ApiErrorCode;
    message: string;
    details?: ErrorDetail | ErrorDetail[];
};

export type ErrorCondition = {
    condition: boolean;
    execute?: () => void;
    message?: string;
    status?: number;
    apiError?: ApiErrorCode;
    cause?: unknown;
    context?: Record<string, unknown>;
};

export type ApiErrorData = Required<Pick<ApiErrorOptions, "status">> &
    Pick<ApiErrorOptions, "details" | "context"> & { code: ApiErrorCode };
