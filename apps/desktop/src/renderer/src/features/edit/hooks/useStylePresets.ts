
/**
 * 字幕样式预设库的页面态：启动拉一次列表，导入 zip 后刷新。
 * 宿主未接 edit:presets.* 时返回空列表并在面板上给出提示，不伪造成功。
 */
import { useCallback, useEffect, useState } from 'react'
import type {
  StylePreset,
  StylePresetFont
} from '../../../../../shared/contracts/editor'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import { importStylePresets, listStylePresets } from '../api'

export interface StylePresetsState {
  presets: StylePreset[]
  fonts: StylePresetFont[]
  /** 宿主实际读取的库目录：为空列表时显示在面板上，避免「静默空」查不出原因。 */
  dir: string
  busy: boolean
  message: string | null
  importNow: () => Promise<void>
  refresh: () => Promise<void>
}

export function useStylePresets(api: SubtitleApi): StylePresetsState {
  const [presets, setPresets] = useState<StylePreset[]>([])
  const [fonts, setFonts] = useState<StylePresetFont[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [dir, setDir] = useState('')

  const refresh = useCallback(async () => {
    const result = await listStylePresets(api)
    setPresets(result.presets)
    setFonts(result.fonts)
    setDir(result.dir ?? '')
    if (!result.ok && result.error) setMessage(result.error)
  }, [api])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const importNow = useCallback(async () => {
    setBusy(true)
    try {
      const result = await importStylePresets(api)
      if (result.canceled) return
      setPresets(result.presets)
      setMessage(
        result.ok
          ? `导入 ${result.imported} 条预设（跳过 ${result.skipped}）` +
              (result.warnings.length ? `，${result.warnings.length} 条提示` : '')
          : (result.error ?? '导入失败')
      )
      if (result.ok) {
        const listed = await listStylePresets(api)
        setFonts(listed.fonts)
      }
    } finally {
      setBusy(false)
    }
  }, [api])

  return { presets, fonts, dir, busy, message, importNow, refresh }
}