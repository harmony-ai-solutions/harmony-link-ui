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
         * Create an item from uploaded files.
         *
         * The engine's contract: the item is created first, then each file is
         * validated and STORED even when it is rejected. A 422 therefore still
         * leaves a usable row in the library — the failure state carries the
         * item id so the banner can offer "open the item".
         *
         * @param {{name: string, variant: string, author?: string, licence?: string,
         *   rightsUrl?: string, files: Array<{file: File|Blob, kind?: string}>}} input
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
            try {
                const provenance = { source: 'import' };
                if (input.author) provenance.author = String(input.author).trim();
                if (input.licence) provenance.licence = String(input.licence).trim();
                if (input.rightsUrl) provenance.rights_url = String(input.rightsUrl).trim();
                item = await service.createLibraryItem({ name, variant, provenance });
                set({ importState: { status: 'running', kind: 'files', itemId: item?.id ?? null, created: 1 } });

                const result = await service.importLibraryAssets(item.id, files);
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

        /** Reset the import banner. */
        clearImportState: () => set({ importState: IDLE_IMPORT_STATE }),
    }));
}

/** Shared singleton used by the views. */
const useAvatarLibraryStore = createAvatarLibraryStore();

export default useAvatarLibraryStore;
