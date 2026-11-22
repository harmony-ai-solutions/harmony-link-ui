import { useEffect, useState } from 'react';
import { fetchAvatarAssetObjectUrl } from '../services/avatar/avatarProfileService.js';

/**
 * Load one avatar asset thumbnail as a SHARED object URL.
 *
 * Asset bytes sit behind the management API key, so an `<img src>` cannot load
 * them directly — every avatar preview is fetched with auth and painted from an
 * object URL. The tiny registry below dedupes those fetches and refcounts the
 * URLs: the library grid, the detail panel and the appearance picker can all
 * ask for the same thumb without downloading it twice, and the URL is revoked
 * exactly when the last holder unmounts.
 *
 * @typedef {{url: string|null, refs: number, promise: Promise<string|null>|null}} Entry
 * @type {Map<string, Entry>}
 */
const entries = new Map();

/**
 * Acquire a holder on one asset path.
 *
 * @param {string} path
 * @returns {Promise<string|null>}
 */
function acquire(path) {
    let entry = entries.get(path);
    if (!entry) {
        entry = { url: null, refs: 0, promise: null };
        entries.set(path, entry);
        entry.promise = fetchAvatarAssetObjectUrl(path).then((url) => {
            entry.url = url;
            return url;
        });
    }
    entry.refs += 1;
    return entry.promise;
}

/**
 * Release a holder; the URL is revoked when the last one lets go.
 *
 * @param {string} path
 */
function release(path) {
    const entry = entries.get(path);
    if (!entry) return;
    entry.refs -= 1;
    if (entry.refs > 0) return;
    entries.delete(path);
    if (entry.url) {
        try {
            URL.revokeObjectURL(entry.url);
        } catch {
            /* URL API unavailable (tests) — nothing to revoke */
        }
    }
}

/** Test/teardown seam: drop every cached URL. */
export function resetAvatarAssetImageCache() {
    for (const path of Array.from(entries.keys())) {
        const entry = entries.get(path);
        entries.delete(path);
        if (entry?.url) {
            try {
                URL.revokeObjectURL(entry.url);
            } catch {
                /* ignore */
            }
        }
    }
}

/**
 * @param {string|null|undefined} path - a client asset path (`/api/avatar/assets/...`)
 * @returns {string|null} object URL, or null while loading / when unavailable
 */
export default function useAvatarAssetImage(path) {
    const [src, setSrc] = useState(null);
    const key = typeof path === 'string' && path !== '' ? path : null;

    useEffect(() => {
        let active = true;
        if (!key) {
            setSrc(null);
            return undefined;
        }
        setSrc(null);
        acquire(key).then((url) => {
            if (active) setSrc(url);
        });
        return () => {
            active = false;
            release(key);
        };
    }, [key]);

    return src;
}
