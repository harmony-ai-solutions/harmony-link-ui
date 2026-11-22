import {defineConfig} from 'vite'
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
    plugins: [
        react(),
        tailwindcss()
    ],
    optimizeDeps: {
        // Phase 6-2: the rive adapter reaches its peer runtime with a lazy
        // `import('@rive-app/canvas-advanced')`. Keeping it out of the
        // pre-bundle means Vite serves the package's own ESM file, so its
        // `import.meta.url`-relative default wasm lookup is never rewritten;
        // the host always passes `locateFile` (see
        // src/components/avatar/rive/riveWasm.js). The `?url` import of
        // `rive.wasm` is emitted as a hashed asset by Vite in both dev and
        // `vite build`.
        exclude: ['@rive-app/canvas-advanced'],
    },
})
