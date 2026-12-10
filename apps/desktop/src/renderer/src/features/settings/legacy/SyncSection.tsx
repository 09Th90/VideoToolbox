// @version 4.22.5

/**
 * 校准知识 / 声纹模板同步（真实状态，2026-12-03 接线）。
 *
 * 产品语义：**下载手动、上传自动**。
 * - 开关只控制"自动上传"（校准收尾 / 声纹录入 / 退出时后台上传），落到 update.autoSync；
 * - 两个「立即下载」按钮走 settings:action(syncPull)，返回真实的条数 / 失败原因；
 * - 状态卡走 settings:action(syncStatus)，数字全部来自 Python 通道，不造假。
 *
 * 已知边界（如实展示）：远端下发的是"学习库候选"时对 TS 校准生效；
 * 纯术语 / 上下文增量需经 Python 引擎侧校准才落地，本应用不绕开这条链路。
 */
import { useCallback, useEffect, useState } from 'react'
import type { SyncChannel, SyncStatusSnapshot } from '../../../../../shared/types'
import type { FeatureConfigApi } from '../../../app/feature-types'
import { Btn, Card, FieldRow, Switch, useToast } from '../../../ui/primitives'
import type { SettingsApi } from '../api'

interface SyncSectionProps {
  config: FeatureConfigApi
  service?: SettingsApi
}

type NoticeLevel = 'ok' | 'err' | 'info'

export function SyncSection({ config, service }: SyncSectionProps) {
  const toast = useToast()
  const source = config.values.update
  const [autoSync, setAutoSync] = useState<boolean>(source.autoSync ?? true)
  const [busy, setBusy] = useState<SyncChannel | 'all' | null>(null)
  const [snapshot, setSnapshot] = useState<SyncStatusSnapshot | null>(null)
  const [notice, setNotice] = useState<{ level: NoticeLevel; text: string } | null>(null)

  useEffect(() => {
    setAutoSync(source.autoSync ?? true)
  }, [source.autoSync])

  const refresh = useCallback(async (): Promise<void> => {
    if (!service) return
    const result = await service.action({ op: 'syncStatus' })
    if (result.sync) setSnapshot(result.sync)
    if (!result.ok) setNotice({ level: 'err', text: result.message })
  }, [service])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const persist = async (next: boolean): Promise<void> => {
    try {
      await config.save({ update: { ...source, autoSync: next } })
      setNotice({
        level: 'ok',
        text: next
          ? '已开启自动上传：校准收尾、声纹录入与退出时会后台上传新词条。'
          : '已关闭自动上传；「立即下载」仍可手动拉取远端更新。'
      })
      toast('同步', next ? '已开启自动上传' : '已关闭自动上传', next ? 'success' : 'info')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setNotice({ level: 'err', text: message })
      toast('同步', message, 'error')
      setAutoSync(source.autoSync ?? true)
    }
  }

  const pull = async (channel: SyncChannel | 'all'): Promise<void> => {
    if (!service) return
    setBusy(channel)
    setNotice(null)
    const result = await service.action({ op: 'syncPull', channel })
    setBusy(null)
    if (result.sync) setSnapshot(result.sync)
    setNotice({ level: result.ok ? 'ok' : 'err', text: result.message })
    toast('立即下载', result.message, result.ok ? 'success' : 'error')
  }

  const calib = snapshot?.calib
  const vp = snapshot?.voiceprint

  return (
    <Card
      title="校准知识 / 声纹模板同步"
      caption="下载手动（点按钮拉取远端更新），上传自动（校准收尾 / 声纹录入 / 退出时后台上传）。两条通道共用哑存储根，各自独立收件箱。"
      className="stg-card"
    >
      <FieldRow label="自动上传（校准收尾 / 声纹录入 / 退出后台上传）">
        <Switch checked={autoSync} onChange={(next) => void persist(next)} />
      </FieldRow>

      <div className="hrow stg-actions">
        <Btn icon="sync" disabled={busy !== null} onClick={() => void pull('calib')}>
          {busy === 'calib' ? '下载中…' : '立即下载（校准知识）'}
        </Btn>
        <Btn icon="sync" disabled={busy !== null} onClick={() => void pull('voiceprint')}>
          {busy === 'voiceprint' ? '下载中…' : '立即下载（声纹模板）'}
        </Btn>
      </div>

      {snapshot ? (
        <div className="field-note" style={{ padding: '0 2px', lineHeight: 1.7 }}>
          <div>
            校准知识：
            {calib?.available
              ? `${calib.remoteOk ? '远端可用' : '远端缺失'} · 生效 ${calib.appliedEntries ?? 0} 条 · 收件箱 ${
                  calib.inboxFiles ?? 0
                } 文件 · 学习库 confirmed ${calib.kbConfirmed ?? 0} 条 · 已推送台账 ${calib.pushedLedger ?? 0} 条`
              : calib?.reason || '不可用'}
          </div>
          <div>
            声纹模板：
            {vp?.available
              ? `${vp.templates ?? 0} 个（他人同步 ${vp.synced ?? 0} / 本机 ${vp.local_only ?? 0}）· 待传 ${
                  vp.pending ?? 0
                } · 冲突 ${vp.conflicts ?? 0}`
              : vp?.reason || '不可用'}
          </div>
          {calib?.syncRoot ? <div>远端根：{calib.syncRoot}</div> : null}
          {vp?.last_pull_ts ? <div>声纹最近拉取：{vp.last_pull_ts}</div> : null}
        </div>
      ) : (
        <div className="field-note" style={{ padding: '0 2px' }}>
          {service ? '正在读取同步状态…' : '当前宿主未提供设置服务，无法读取同步状态。'}
        </div>
      )}

      <div className="field-note" style={{ padding: '0 2px' }}>
        说明：远端下发的学习库候选对字幕校准直接生效；纯术语 / 上下文增量需经 Python 引擎侧校准才落地，本应用不绕开该链路。
      </div>

      {notice ? (
        <div className={`stg-notice is-${notice.level === 'ok' ? 'ok' : notice.level === 'err' ? 'error' : 'info'}`}>
          {notice.text}
        </div>
      ) : null}
    </Card>
  )
}
