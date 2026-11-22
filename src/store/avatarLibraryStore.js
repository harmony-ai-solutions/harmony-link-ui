/**
 * Avatar Library store (avatar feature phase 4-2).
 *
 * Owns the library list, the one-at-a-time detail manifest and the import flow's
 * typed-reject state. The ENGINE is the only source of truth for rows and
 * validation; this store never drops a rejected file and never invents a
 * success — a 422 lands in `importState` verbatim.
 *
 * Dependency-injectable on purpose (`createAvatarLibraryStore(service)`), so
 * `node --test` can drive the import error mapping without a network or a
 * browser: see `avatarLibraryStore.test.js`.
 */

import { create } from 'zustand';
import * as defaultService from '../services/avatar/avatarProfileService.js';
import { normalizeImportFailure } from '../utils/avatarRejectCodes.js';
import {
    importProvenance,
    isWatermarkedItem,
    isWatermarkedManifest,
} from '../utils/avatarRiveWatermark.js';

/**
 * @typedef {Object} ImportState
 * @property {'idle'|'running'|'done'|'failed'} status
 * @property {'files'|'bundle'} [kind]
 * @property {string|null} [itemId] - the item created for this import
 * @property {number} [created] - items created (0 or 1)
 * @property {Object|null} [result] - ImportResult / BundleInstallResult on success
 * @property {import('../utils/avatarRejectCodes.js').ImportFailure|null} [failure]
 * @property {string} [error] - client-side message (no item created)
 */

const IDLE_IMPORT_STATE = Object.freeze({ status: 'idle' });

/**
 * @param {Object} service - defaults to the real avatar service
 * @returns {import('zustand').UseBoundStore<import('zustand').StoreApi<Object>>}
 */
export function createAvatarLibraryStore(service = defaultService) {
    return create((set, get) => ({
        /** @type {Array<Object>} */
        items: [],
        isLoading: false,
        /** @type {string|null} */
        error: null,
        /** @type {Record<string, Object>} */
        manifestById: {},
        /** @type {string|null} */
        manifestLoadingId: null,
        /** @type {ImportState} */
        importState: IDLE_IMPORT_STATE,

        /**
         * Refresh the whole library. A failure keeps the previous list (a
         * transient network blip must not blank the grid).
         *
         * @returns {Promise<{ok: boolean, items?: Array<Object>, error?: string}>}
         */
        loadLibrary: async () => {
            set({ isLoading: true, error: null });
            try {
                const items = await service.listLibrary();
                set({ items: Array.isArray(items) ? items : [], isLoading: false });
                return { ok: true, items: get().items };
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                set({ isLoading: false, error: message });
                return { ok: false, error: message };
            }
        },

        /**
         * Soft-delete one item, then refresh. The engine keeps a tombstone (the
         * bytes are reclaimed by its GC); the row leaves this list.
         *
         * @param {string} itemId
         * @returns {Promise<{ok: boolean, error?: string}>}
         */
        deleteItem: async (itemId) => {
            try {
                await service.deleteLibraryItem(itemId);
                set((state) => ({ items: state.items.filter((item) => item.id !== itemId) }));
                return { ok: true };
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                return { ok: false, error: message };
            }
        },

        /**
         * Load (and cache) one item's resolved variant manifest.
         *
         * @param {string} itemId
         * @returns {Promise<{ok: boolean, manifest?: Object, error?: string}>}
         */
        loadManifest: async (itemId) => {
            set({ manifestLoadingId: itemId });
            try {
                const manifest = await service.getLibraryManifest(itemId);
                set((state) => ({
                    manifestById: { ...state.manifestById, [itemId]: manifest },
                    manifestLoadingId: null,
                }));
                return { ok: true, manifest };
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                set({ manifestLoadingId: null });
                return { ok: false, error: message };
            }
        },

        /**
         * Promote the engine's watermark flag into `provenance.watermarked`.
         *
         * The library LIST route does not send assets, so `provenance` is the
         * only durable place the card/picker badge can read from. The engine
         * (`.riv` gate) records the flag on the asset; after an import we read
         * the resolved manifest once and, when it is watermarked, PUT that fact
         * into provenance. Best effort: a failed reconcile never fails the
         * import, and it never *removes* a flag.
         *
         * @param {string} itemId
         * @param {unknown} baseProvenance
         * @returns {Promise<boolean>} true when provenance was updated
         */
        reconcileWatermarkProvenance: async (itemId, baseProvenance) => {
            if (typeof itemId !== 'string' || itemId === '') return false;
            if (isWatermarkedItem({ provenance: baseProvenance })) return false;
            if (typeof service.getLibraryManifest !== 'function'
                || typeof service.updateLibraryItem !== 'function') {
                return false;
            }
            try {
                const resolved = await service.getLibraryManifest(itemId);
                if (!isWatermarkedManifest(resolved)) return false;
                const provenance = baseProvenance && typeof baseProvenance === 'object'
                    ? { ...baseProvenance, watermarked: true }
                    : { source: 'import', watermarked: true };
                await service.updateLibraryItem(itemId, { provenance });
                return true;
            } catch {
                return false;
            }
        },

        /**
         * Create an item from uploaded files.
         *
         * The engine's contract: the item is created first, then each file is
         * validated and STORED even when it is rejected. A 422 therefore still
         * leaves a usable row in the library — the failure state carries the
         * item id so the banner can offer "open the item".
         *
         * @param {{name: string, variant: string, author?: string, licence?: string,
         *   rightsUrl?: string, files: Array<{file: File|Blob, kind?: string}>,
         *   watermarked?: boolean}} input - `watermarked` is set ONLY after the
         *   dialog's explicit "import anyway" override (phase 6-2).
         * @returns {Promise<{ok: boolean, item?: Object, result?: Object,
         *   failure?: Object, error?: string}>}
         */
        importFiles: async (input) => {
            const name = typeof input?.name === 'string' ? input.name.trim() : '';
            const variant = typeof input?.variant === 'string' ? input.variant : '';
            const files = Array.isArray(input?.files) ? input.files : [];
            if (name === '' || variant === '' || files.length === 0) {
                const error = 'name, variant and at least one file are required';
                set({ importState: { status: 'failed', kind: 'files', error } });
                return { ok: false, error };
            }

            set({ importState: { status: 'running', kind: 'files', created: 0 } });
            let item = null;
            const provenance = importProvenance(input, input.watermarked === true);
            try {
                item = await service.createLibraryItem({ name, variant, provenance });
                set({ importState: { status: 'running', kind: 'files', itemId: item?.id ?? null, created: 1 } });

                const result = await service.importLibraryAssets(item.id, files);
                // The engine is authoritative: if its gate flagged the rig, the
                // badge must show even when the local pre-scan missed it.
                await get().reconcileWatermarkProvenance(item.id, item?.provenance ?? provenance);
                set({
                    importState: {
                        status: 'done',
                        kind: 'files',
                        itemId: item.id,
                        created: 1,
                        result,
                    },
                });
                await get().loadLibrary();
                return { ok: true, item, result };
            } catch (error) {
                const failure = normalizeImportFailure(error);
                set({
                    importState: {
                        status: 'failed',
                        kind: 'files',
                        itemId: item?.id ?? null,
                        created: item ? 1 : 0,
                        failure,
                    },
                });
                if (item) await get().loadLibrary();
                return { ok: false, item, failure };
            }
        },

        /**
         * Install a `.sba` bundle (uploaded bytes). Idempotent engine-side: a
         * re-install answers `alreadyInstalled: true` and creates nothing.
         *
         * @param {File|Blob} file
         * @param {{source?: 'import'|'marketplace'}} [options]
         * @returns {Promise<{ok: boolean, result?: Object, failure?: Object, error?: string}>}
         */
        installBundle: async (file, { source = 'import' } = {}) => {
            if (!file) {
                const error = 'a bundle file is required';
                set({ importState: { status: 'failed', kind: 'bundle', error } });
                return { ok: false, error };
            }
            set({ importState: { status: 'running', kind: 'bundle' } });
            try {
                const result = await service.installLibraryBundle(file, { source });
                // A `.sba` can carry a watermarked rig too; mirror the engine's
                // asset flag into provenance so the badge survives every list
                // read (best effort, never fails the install).
                await get().reconcileWatermarkProvenance(result?.item?.id, result?.item?.provenance);
                set({
                    importState: {
                        status: 'done',
                        kind: 'bundle',
                        itemId: result?.item?.id ?? null,
                        created: result?.alreadyInstalled ? 0 : 1,
                        result,
                    },
                });
                await get().loadLibrary();
                return { ok: true, result };
            } catch (error) {
                const failure = normalizeImportFailure(error);
                set({ importState: { status: 'failed', kind: 'bundle', failure } });
                return { ok: false, failure };
            }
        },

        /**
         * Persist an authored variant manifest into the item's `manifest_json`.
         *
         * The engine's 1-3 library update route is `PUT /api/avatar/library/:id`
         * with a `manifest_json` object (the shared client's
         * `updateLibraryItem(itemId, {manifest})`), so the 6-2 mapping editor
         * writes through the existing CRUD surface — no invented endpoint.
         *
         * @param {string} itemId
         * @param {Record<string, unknown>} manifestInput - authored JSON object
         * @returns {Promise<{ok: boolean, item?: Object, error?: string}>}
         */
        saveManifest: async (itemId, manifestInput) => {
            if (typeof itemId !== 'string' || itemId === '') {
                return { ok: false, error: 'a library item id is required' };
            }
            if (!manifestInput || typeof manifestInput !== 'object' || Array.isArray(manifestInput)) {
                return { ok: false, error: 'the manifest must be a JSON object' };
            }
            try {
                const item = await service.updateLibraryItem(itemId, { manifest: manifestInput });
                try {
                    const resolved = await service.getLibraryManifest(itemId);
                    set((state) => ({
                        manifestById: { ...state.manifestById, [itemId]: resolved },
                    }));
                } catch {
                    /* the cache refresh is not part of the write contract */
                }
                await get().loadLibrary();
                return { ok: true, item };
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                return { ok: false, error: message };
            }
        },

        /** Reset the import banner. */
        clearImportState: () => set({ importState: IDLE_IMPORT_STATE }),
    }));
}

/** Shared singleton used by the views. */
const useAvatarLibraryStore = createAvatarLibraryStore();

export default useAvatarLibraryStore;
