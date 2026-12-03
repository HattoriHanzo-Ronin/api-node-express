import jwt from "jsonwebtoken";
import type { SignOptions } from "jsonwebtoken";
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
export default class JwtProvider<
    Payload extends object,
    VerifiedPayload extends Payload = Payload
> implements TokenProvider<Payload, VerifiedPayload> {
    private readonly secret: string;
    private readonly expiresIn: SignOptions["expiresIn"];

    constructor({ secret, expiresIn }: JwtProviderDependencies) {
        this.secret = secret;
        this.expiresIn = expiresIn;
    }

    /**
     * Creates a signed token
     *
     * @param params.payload Token payload
     * @returns Signed token
     */
    create({ payload }: CreateTokenParams<Payload>) {
        return jwt.sign(payload, this.secret, { expiresIn: this.expiresIn });
    }

    /**
     * Verifies and decodes a token
     *
     * @param params.token Signed token
     * @returns Decoded token payload
     * @throws {ApiError} When the token is invalid
     */
    verify({ token }: VerifyTokenParams) {
        try {
            const payload = jwt.verify(token, this.secret);
            return payload as VerifiedPayload;
        } catch (err) {
            ApiError.handle([
                {
                    condition: err instanceof jwt.JsonWebTokenError,
                    message: "Token no válido",
                    status: 401,
                    apiError: API_ERROR.invalidToken,
                    cause: err
                }
            ]);

            throw err;
        }
    }
}
