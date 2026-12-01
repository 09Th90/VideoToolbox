/**
 * 字幕翻译（未迁）：手写 JSX 兼容层。
 *
 * 为什么没进 schema：线程数是数字型；「翻译服务」的取值是联合类型
 * （bing / deepl / deeplx / google），用 enum + string 写回会绕过类型收窄，
 * 容易在写回时把非法值塞进 TranslateConfig。等契约补上 number 与类型化 enum 再迁。
 */
import { useEffect, useState } from 'react'
import type { TranslateService } from '../../../../../shared/types'
import type { FeatureConfigApi } from '../../../app/feature-types'
import { Btn, Card, Combo, FieldRow, Spin, Switch, useToast } from '../../../ui/primitives'
import { CompatNote } from './CompatNote'

const TRANSLATE_SERVICES = [
  { value: 'bing', label: '微软翻译' },
  { value: 'deepl', label: 'DeepL' },
  { value: 'deeplx', label: 'DeepLx' },
  { value: 'google', label: '谷歌翻译' }
]

const LANGUAGES = [
  { value: '简体中文', label: '简体中文' },
  { value: '繁体中文', label: '繁体中文' },
  { value: '英语', label: '英语' },
  { value: '日语', label: '日语' },
  { value: '韩语', label: '韩语' }
]

export function TranslateSection({ config }: { config: FeatureConfigApi }) {
  const toast = useToast()
  const [service, setService] = useState<TranslateService>(config.values.translate.service)
  const [enabled, setEnabled] = useState(config.values.translate.enabled)
  const [target, setTarget] = useState(config.values.translate.target)
  const [threads, setThreads] = useState(config.values.translate.threads)

  const translate = config.values.translate

  useEffect(() => {
    setService(translate.service)
    setEnabled(translate.enabled)
    setTarget(translate.target)
    setThreads(translate.threads)
  }, [JSON.stringify(translate)])

  const save = async (): Promise<void> => {
    try {
      await config.save({
        translate: {
          ...config.values.translate,
          service,
          enabled,
          target,
          threads
        }
      })
      toast('字幕引擎', '翻译运行参数已保存', 'ok')
    } catch (error) {
      toast('字幕引擎', error instanceof Error ? error.message : '保存失败', 'error')
    }
  }

  return (
    <Card title="字幕翻译" className="stg-card">
      <CompatNote reason="未 schema 化：本组含数字型线程数与联合类型枚举（TranslateService），当前契约只覆盖 string / boolean / enum / path / secret。" />

      <FieldRow label="翻译服务">
        <Combo value={service} options={TRANSLATE_SERVICES} onChange={(value) => setService(value as TranslateService)} />
      </FieldRow>
      <div className="hrow">
        <span className="grow">翻译字幕</span>
        <Switch checked={enabled} onChange={setEnabled} />
      </div>
      <FieldRow label="目标语言">
        <Combo value={target} options={LANGUAGES} onChange={setTarget} />
      </FieldRow>
      <FieldRow label="线程数" note="请求并行处理的数量，免费机翻端点已内置全局限速保护，设置过大不会更快">
        <Spin value={threads} min={1} max={16} onChange={setThreads} />
      </FieldRow>
      <div className="hrow">
        <Btn primary icon="save" onClick={() => void save()}>保存并应用</Btn>
      </div>
      <div className="field-note">
        说明：本复刻仅展示代表性引擎参数；完整转录 / 合成参数在原程序中由内嵌引擎设置界面（约 30 张卡片）懒加载提供。
      </div>
    </Card>
  )
}
