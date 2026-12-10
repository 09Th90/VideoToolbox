// @version 4.22.5

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import '../styles/tokens.css'
import '../styles/base.css'
import '../styles/chrome.css'
import '../styles/components.css'
import '../styles/pages.css'

const container = document.getElementById('root')
if (!container) throw new Error('缺少 #root 容器')

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
)
