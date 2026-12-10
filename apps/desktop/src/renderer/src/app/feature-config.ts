// @version 4.22.5

/**
 * 把 ConfigProvider 收窄成积木可用的 config 接口。
 * 页面只拿到 values / ready / error / save，不接触 Provider 内部实现。
 */
import { useMemo } from 'react'
import { useConfig } from '../store/config'
import type { FeatureConfigApi } from './feature-types'

export function useFeatureConfig(): FeatureConfigApi {
  const { config, ready, error, save } = useConfig()

  return useMemo(
    () => ({ values: config, ready, error, save }),
    [config, ready, error, save]
  )
}
