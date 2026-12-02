import type { API_ERROR } from "../../config/errors.js";

export type ApiErrorCode = (typeof API_ERROR)[keyof typeof API_ERROR];

export type ApiErrorParams = {
    message: string;
    status?: number;
    apiError?: ApiErrorCode;
    cause?: unknown;
    context?: Record<string, unknown>;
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

export type ApiErrorData = Required<Pick<ApiErrorParams, "status">> &
    Pick<ApiErrorParams, "context"> & { code: ApiErrorCode };
