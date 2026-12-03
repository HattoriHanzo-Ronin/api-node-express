import ENV from "../../../config/environment.js";
import type {
    DirectoryCacheEntries,
    DirectoryCacheTimeouts,
    DirectoryHash
} from "../../../types/utils/directory-cache.js";
import type Cache from "../cache.js";

/**
 * Manages cached directory versions for each owner
 *
 * @author HattoriHanzo-Ronin
 */
export default class DirectoryCache implements Cache<DirectoryHash> {
    private static readonly INACTIVITY_TIMEOUT = ENV.directoryCacheInactivityTimeout;

    private cache: DirectoryCacheEntries = new Map();
    private clearTimeouts: DirectoryCacheTimeouts = new Map();

    /**
     * Inserts or updates a cached value
     *
     * @param ownerId Cache owner identifier
     * @param key Cache entry key
     * @param value Value to cache
     */
    set(ownerId: string, key: string, value: DirectoryHash) {
        let entry = this.cache.get(ownerId);
        if (!entry) {
            entry = new Map();
            this.cache.set(ownerId, entry);
        }

        entry.set(key, value);
        this.clear(ownerId, key);
    }

    /**
     * Returns a cached value
     *
     * @param ownerId Cache owner identifier
     * @param key Cache entry key
     * @returns Cached value or undefined if not found
     */
    get(ownerId: string, key: string) {
        if (!this.has(ownerId, key)) {
            return undefined;
        }

        return this.cache.get(ownerId)?.get(key);
    }

    /**
     * Returns cached keys for an owner
     *
     * @param ownerId Cache owner identifier
     * @returns Cached keys
     */
    keys(ownerId: string) {
        return [...(this.cache.get(ownerId)?.keys() ?? [])];
    }

    /**
     * Checks whether a cached value exists
     *
     * @param ownerId Cache owner identifier
     * @param key Cache entry key
     * @returns Whether the cached value exists
     */
    has(ownerId: string, key: string) {
        return this.cache.get(ownerId)?.has(key) === true;
    }

    /**
     * Removes a cached value
     *
     * @param ownerId Cache owner identifier
     * @param key Cache entry key
     */
    delete(ownerId: string, key: string) {
        if (!this.has(ownerId, key)) {
            return;
        }

        const entry = this.cache.get(ownerId);
        if (!entry) {
            return;
        }

        entry.delete(key);
        if (!entry.size) {
            this.cache.delete(ownerId);
        }

        const clearTimeouts = this.clearTimeouts.get(ownerId);
        if (!clearTimeouts) {
            return;
        }

        clearTimeout(clearTimeouts.get(key));
        clearTimeouts.delete(key);
        if (!clearTimeouts.size) {
            this.clearTimeouts.delete(ownerId);
        }
    }

    private clear(ownerId: string, key: string): void {
        let clearTimeouts = this.clearTimeouts.get(ownerId);
        if (!clearTimeouts) {
            clearTimeouts = new Map();
            this.clearTimeouts.set(ownerId, clearTimeouts);
        }

        const previousTimeout = clearTimeouts.get(key);
        if (previousTimeout) {
            clearTimeout(previousTimeout);
        }

        const timeout = setTimeout(() => this.delete(ownerId, key), DirectoryCache.INACTIVITY_TIMEOUT);
        clearTimeouts.set(key, timeout);
    }
}
