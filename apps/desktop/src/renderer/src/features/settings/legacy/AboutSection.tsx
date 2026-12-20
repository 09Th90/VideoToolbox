
/**
 * 更新与关于（几何对齐 refs/settings-about 行表）：
 *   - 程序更新：经 settings:action(checkUpdate) 真实查询更新源，把 current / latest /
 *     hasUpdate / url 渲染到界面；无源或失败时如实显示后端 message。
 *   - 关于：版本信息 + 许可全文 / 组件来源（经 shell:open 打开本机声明文件）。
 * 行表：card1 226,167,920,149；card2 226,326,920,125；按钮 w106 / w134 并排。
 */
import { useState } from 'react'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type { SettingsUpdateInfo } from '../../../../../shared/contracts/settings'
import { Btn, Card, useToast } from '../../../ui/primitives'
import type { SettingsApi } from '../api'

interface AboutSectionProps {
  service?: SettingsApi
  api?: SubtitleApi
}

export function AboutSection({ service, api }: AboutSectionProps) {
  const toast = useToast()
  const [checking, setChecking] = useState(false)
  const [update, setUpdate] = useState<SettingsUpdateInfo | null>(null)
  const [message, setMessage] = useState<string>('')
  const [level, setLevel] = useState<'ok' | 'err' | 'info'>('info')

  const currentVersion = update?.current || __APP_VERSION__

  const checkUpdate = async (): Promise<void> => {
    if (!service) return
    setChecking(true)
    setMessage('')
    const result = await service.action({ op: 'checkUpdate' })
    setChecking(false)
    if (result.ok && result.update) {
      setUpdate(result.update)
      setLevel(result.update.hasUpdate ? 'ok' : 'info')
      setMessage(result.message)
      toast('检查更新', result.message, result.update.hasUpdate ? 'success' : 'info')
    } else {
      setLevel('err')
      setMessage(result.message)
      toast('检查更新', result.message, 'error')
    }
  }

  const openDoc = async (kind: 'license' | 'sources'): Promise<void> => {
    const bridge = api as Partial<SubtitleApi> & {
      shellOpen?: (request: { path: string; reveal?: boolean }) => Promise<{ ok: boolean; error?: { message: string } }>
    }
    if (typeof bridge?.shellOpen !== 'function') {
      setLevel('err')
      setMessage('当前宿主未提供 shell:open 通道，无法打开声明文件。')
      return
    }
    // 声明文件随包位于 docs 目录；运行时按相对 docs 路径打开，缺失时由后端如实返回失败。
    const relative = kind === 'license' ? 'docs/LICENSE.md' : 'docs/THIRD_PARTY.md'
    try {
      const result = await bridge.shellOpen({ path: relative, reveal: false })
      if (result.ok) {
        setLevel('ok')
        setMessage(kind === 'license' ? '已打开许可全文。' : '已打开组件来源清单。')
      } else {
        setLevel('err')
        setMessage(result.error?.message || '打开声明文件失败。')
      }
    } catch (error) {
      setLevel('err')
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <>
      <Card
        title="程序更新"
        caption="检查并安装新版本；任意版本可升可降，源码模式不自动安装，启动时仅在有新版本时提示"
        className="stg-card ab-card ab-card-1"
      >
        <div className="ab-row ab-label field-label">当前版本 v{currentVersion}</div>
        <div className="ab-row">
          <Btn icon="update" style={{ width: 106 }} disabled={checking} onClick={() => void checkUpdate()}>
            {checking ? '检查中…' : '检查更新'}
          </Btn>
          {update?.hasUpdate && update.url ? (
            <span className="field-note">最新版本 {update.latest}，可在更新页下载：{update.url}</span>
          ) : null}
        </div>
        {update && !update.hasUpdate && !checking ? (
          <div className="field-note stg-sub-note">当前已是最新版本 v{update.current}。</div>
        ) : null}
        {update?.notes ? <div className="field-note stg-sub-note">{update.notes}</div> : null}
        <div className="field-note stg-sub-note">
          更新会下载新版本并在你确认后替换程序文件，完成后自动重新打开；更新前请先关闭正在进行的下载或字幕处理任务
        </div>
        {message ? <div className={`stg-notice is-${level === 'ok' ? 'ok' : level === 'err' ? 'error' : 'info'}`}>{message}</div> : null}
      </Card>

      <Card title="关于" className="stg-card ab-card ab-card-2">
        <div className="ab-row ab-label field-label">视频工具箱 v{currentVersion}</div>
        <div className="ab-row ab-desc field-label">内置第三方字幕引擎，许可与来源见 docs\ 下声明文件</div>
        <div className="ab-row ab-btn-row">
          <Btn icon="certificate" style={{ width: 134 }} onClick={() => void openDoc('license')}>打开许可全文</Btn>
          <Btn icon="document" style={{ width: 134 }} onClick={() => void openDoc('sources')}>查看组件来源</Btn>
        </div>
      </Card>
    </>
  )
}
