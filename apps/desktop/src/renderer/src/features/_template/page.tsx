// @version 4.22.5

import { useEffect, useState } from 'react'
import type { FeaturePageProps } from '../../app/feature-types'
import { Btn, Card } from '../../ui/primitives'
import { createTemplateApi } from './api'
import { StatusCard } from './components/StatusCard'

/**
 * 积木页面入口：默认导出即可被自动发现。
 * 只使用 props.api / props.config / props.events，不依赖任何全局 app 对象。
 */
export default function TemplatePage({ active, api, config, events }: FeaturePageProps) {
  const [status, setStatus] = useState('尚未检查')
  const [lastEvent, setLastEvent] = useState('无')

  useEffect(
    () => events.on('template:ping', () => setLastEvent(new Date().toLocaleTimeString())),
    [events]
  )

  const check = async (): Promise<void> => {
    setStatus('检查中…')
    try {
      const result = await createTemplateApi(api).checkFfmpeg()
      setStatus(result.ffmpeg.ok ? `ffmpeg 可用：${result.ffmpeg.version}` : 'ffmpeg 不可用')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <section className={`page${active ? ' active' : ''}`}>
      <div className="page-head">
        <div className="page-title">积木模板</div>
        <div className="page-caption">
          复制本目录开始一块新积木；下划线开头的目录不会注册，也不会出现在导航
        </div>
      </div>

      <div className="page-scroll">
        <div className="page-stack">
          <Card title="当前积木">
            <div className="field-note">
              id：template · 配置就绪：{config.ready ? '是' : '否'} · 下载目录：
              {config.values.dirs.download || '未设置'}
            </div>
            <div className="hrow">
              <Btn primary onClick={() => void check()}>环境自检</Btn>
              <Btn onClick={() => events.emit('template:ping')}>发送事件</Btn>
            </div>
          </Card>

          <StatusCard label="自检结果">{status}</StatusCard>
          <StatusCard label="最近事件">{lastEvent}</StatusCard>
        </div>
      </div>
    </section>
  )
}
