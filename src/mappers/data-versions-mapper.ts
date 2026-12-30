import type { DataVersion } from "../types/data-versions/data-versions-model.js";

/**
 * Data versions mapper contract
 *
 * @author HattoriHanzo-Ronin
 */
export default interface DataVersionsMapper {
    /**
     * Maps data versions by entity identifier
     *
     * @param source Persistence versions
     * @returns Data versions
     */
    versionsToDomain(source: DataVersion[]): Record<string, string>;
}
