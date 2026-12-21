import { defineConfig } from 'vite'

// 前端根在 web/，构建产物 web/dist（对应 tauri.conf.json 的 frontendDist: "../web/dist"）
export default defineConfig({
  root: 'web',
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Keep editor UI separate from document rendering and lazy vendor code.
          includeDependenciesRecursively: true,
          groups: [
            { name: 'editor-ui', test: /[\\/]src[\\/](ui|present|mindmap|library|tags|writing|writing-ui|shortcuts)\.ts$/ },
            { name: 'editor-core', test: /[\\/]src[\\/](virtual|markup-edit|caret|caret-project|inline-format|details-source|paragraph|list-enter|edit-burst|editing|save-state|save-cadence|draft-key)\.ts$/ },
          ],
        },
      },
    },
  },
})
