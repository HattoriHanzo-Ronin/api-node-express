import jwt from "jsonwebtoken";
import API_ERROR from "../../../config/errors.js";
import ApiError from "../../error/api-error.js";
import type TokenProvider from "../token-provider.js";
import type { CreateTokenParams, VerifyTokenParams } from "../../../types/utils/token-provider.js";
import type { JwtProviderDependencies } from "../../../types/utils/jwt-provider.js";

/**
 * JWT token provider for router control panel sessions
 *
 * @author HattoriHanzo-Ronin
 */
export default class JwtProvider<Payload extends object> implements TokenProvider<Payload> {
    constructor(private readonly dependencies: JwtProviderDependencies) {}

    /**
     * Creates a signed token
     *
     * @param params.payload Token payload
     * @returns Signed token
     */
    create({ payload }: CreateTokenParams<Payload>) {
        return jwt.sign(payload, this.dependencies.secret, { expiresIn: this.dependencies.expiresIn });
    }

    /**
     * Verifies and decodes a token
     *
     * @param params.token Signed token
     * @returns Decoded token payload
     * @throws {ApiError} When the token is invalid
     */
    verify({ token }: VerifyTokenParams) {
        const { routerSessionInvalid } = API_ERROR;
        try {
            const payload = jwt.verify(token, this.dependencies.secret);
            ApiError.handle([
                {
                    condition: typeof payload === "string",
                    message: "Sesión no válida",
                    status: 401,
                    apiError: routerSessionInvalid
                }
            ]);

            return payload as Payload;
        } catch (err) {
            ApiError.handle([
                {
                    condition: err instanceof jwt.JsonWebTokenError,
                    message: "Sesión no válida",
                    status: 401,
                    apiError: routerSessionInvalid,
                    cause: err
                }
            ]);

            throw err;
        }
    }
}
