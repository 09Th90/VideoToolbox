// @version 4.22.5

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { cloneDefaultConfig } from '../../../shared/defaults'
import type { AppConfig, ConfigPatch } from '../../../shared/types'

interface ConfigContextValue {
  config: AppConfig
  ready: boolean
  error: string | null
  save: (patch: ConfigPatch) => Promise<AppConfig>
}

const ConfigContext = createContext<ConfigContextValue | null>(null)

export function ConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig>(() => cloneDefaultConfig())
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const api = window.api
    if (!api) {
      setReady(true)
      return
    }
    api
      .configGet()
      .then((value) => {
        if (!alive) return
        setConfig(value)
        setReady(true)
      })
      .catch((reason: Error) => {
        if (!alive) return
        setError(reason.message)
        setReady(true)
      })
    return () => {
      alive = false
    }
  }, [])

  const save = useCallback(async (patch: ConfigPatch): Promise<AppConfig> => {
    const api = window.api
    if (!api) return config
    const next = await api.configSet(patch)
    setConfig(next)
    return next
  }, [config])

  const value = useMemo<ConfigContextValue>(
    () => ({ config, ready, error, save }),
    [config, ready, error, save]
  )

  return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>
}

export function useConfig(): ConfigContextValue {
  const context = useContext(ConfigContext)
  if (!context) throw new Error('useConfig 必须在 ConfigProvider 内使用')
  return context
}
