import API_ERROR from "../../config/errors.js";
import type { ApiErrorOptions, ErrorCondition, ApiErrorData } from "../../types/utils/api-error.js";

/**
 * API error response
 *
 * @author HattoriHanzo-Ronin
 */
export default class ApiError extends Error {
    private readonly data: ApiErrorData;

    constructor({
        message,
        details,
        status = 500,
        apiError = API_ERROR.internalError,
        cause,
        context
    }: ApiErrorOptions) {
        super(message, { cause });
        this.name = "ApiError";
        this.data = { status, code: apiError, details, context };
    }

    /**
     * Evaluates conditional API error actions
     *
     * @param errors Error conditions to evaluate
     * @param errors[].condition Indicates whether the condition matches
     * @param [errors[].execute] Action executed when the condition matches
     * @param [errors[].message] Error message
     * @param [errors[].status] HTTP status code
     * @param [errors[].apiError] API error code
     * @param [errors[].cause] Original error
     * @param [errors[].context] Diagnostic context
     * @throws {ApiError} When a matching condition defines a message
     */
    static handle(errors: ErrorCondition[]): void {
        for (const { condition, execute, message, status, apiError, cause, context } of errors) {
            if (condition) {
                if (execute) {
                    execute();
                }

                if (message) {
                    throw new ApiError({ message, status, apiError, cause, context });
                }
            }
        }
    }

    /**
     * Returns the serializable error properties
     *
     * @returns Public error properties
     */
    toJSON(): ApiErrorData & Pick<Error, "name"> {
        const { data, ...properties } = this;
        return { ...properties, ...data };
    }

    /**
     * Returns the HTTP status code
     *
     * @returns HTTP status code
     */
    get status(): ApiErrorData["status"] {
        return this.data.status;
    }

    /**
     * Returns the application error code
     *
     * @returns Application error code
     */
    get code(): ApiErrorData["code"] {
        return this.data.code;
    }

    /**
     * Returns the validation details
     *
     * @returns Validation details
     */
    get details(): ApiErrorData["details"] {
        return this.data.details;
    }

    /**
     * Returns the diagnostic context
     *
     * @returns Diagnostic context
     */
    get context(): ApiErrorData["context"] {
        return this.data.context;
    }
}
