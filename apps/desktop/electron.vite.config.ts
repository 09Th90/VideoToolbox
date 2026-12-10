// @version 4.22.5

import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

/**
 * 桌面端构建配置。工作区根为 apps/desktop：
 * 主进程 / preload / renderer 都相对本目录解析，产物落在 apps/desktop/out。
 *
 * 主进程只装配服务；字幕校准的术语表/规则完全由 Python 引擎持有，
 * I3 起不再复制 TS 侧 calib-terms.json 数据资产。
 */
const rendererRoot = resolve(__dirname, 'src/renderer')

/**
 * 生产 CSP：脚本只允许同源文件，禁止内联脚本与 localhost 连接。
 * 开发态保留 index.html 里较宽的 CSP（React Refresh 需要内联 preamble 与 Vite HMR WebSocket），
 * 构建时由本插件替换为严格策略；`tools/gates/check-csp.mjs` 对产物做门禁。
 */
const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

const productionCspPlugin = {
  name: 'vt-production-csp',
  apply: 'build' as const,
  transformIndexHtml(html: string) {
    return html.replace(
      /<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/,
      `<meta http-equiv="Content-Security-Policy" content="${PROD_CSP}" />`
    )
  }
}

export default defineConfig({
  main: {
    // @vt/calib-workflow / @vt/calib-wiki 是 workspace 源码依赖，必须 bundle 进 main 产物；
    // 在 package.json 声明后 externalizeDepsPlugin 默认会将其 externalize，此处显式排除。
    plugins: [externalizeDepsPlugin({ exclude: ['@vt/calib-workflow', '@vt/calib-wiki'] })],
    build: {
      rollupOptions: {
        external: ['original-fs', 'koffi', '@koromix/koffi-win32-x64']
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    root: rendererRoot,
    plugins: [react(), productionCspPlugin],
    server: {
      // Vite 默认 host=localhost，Windows 下 Node 会解析到 ::1 并只监听 IPv6，
      // 而 Electron 侧按 127.0.0.1 连接会 ERR_CONNECTION_REFUSED（窗口白屏）。
      // 显式钉死 IPv4 回环，保证 ELECTRON_RENDERER_URL 与实际监听地址一致。
      host: '127.0.0.1',
      port: 5173,
      strictPort: true
    },
    build: {
      rollupOptions: {
        input: {
          main: resolve(rendererRoot, 'index.html'),
          overlay: resolve(rendererRoot, 'overlay.html')
        }
      }
    }
  }
})
