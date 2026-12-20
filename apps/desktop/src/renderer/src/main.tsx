
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './plugin/runtime-bridge'
import { initPluginSync } from './app/plugin-sync'
import App from './App'
import '../styles/tokens.css'
import '../styles/base.css'
import '../styles/chrome.css'
import '../styles/components.css'
import '../styles/pages.css'

const container = document.getElementById('root')
if (!container) throw new Error('缺少 #root 容器')

// 运行期插件同步：先订阅 plugin:event 再拉取 plugin:list；无 pluginHost 时静默跳过。
initPluginSync()

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
)
