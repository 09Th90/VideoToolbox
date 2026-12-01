import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

/**
 * 主进程只装配服务；字幕校准的术语表/规则完全由 Python 引擎持有，
 * I3 起不再复制 TS 侧 calib-terms.json 数据资产。
 */
export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    root: resolve(process.cwd(), 'src/renderer'),
    plugins: [react()],
    server: {
      // Vite 7 默认 host=localhost，Windows 下 Node 会解析到 ::1 并只监听 IPv6，
      // 而 Electron 侧按 127.0.0.1 连接会 ERR_CONNECTION_REFUSED（窗口白屏）。
      // 显式钉死 IPv4 回环，保证 ELECTRON_RENDERER_URL 与实际监听地址一致。
      host: '127.0.0.1',
      port: 5173,
      strictPort: true
    },
    build: {
      rollupOptions: {
        input: {
          main: resolve(process.cwd(), 'src/renderer/index.html'),
          overlay: resolve(process.cwd(), 'src/renderer/overlay.html')
        }
      }
    }
  }
})

