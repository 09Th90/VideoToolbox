
/**
 * 任务输入卡：链接 / 保存位置 / 画质 / 字幕开关 / 加入并行下载。
 *
 * 保存位置以 Python 设置 dirs.download 为唯一真源：挂载时经 settings:get 读快照，
 * 浏览（ui/DirField → settings:pickDirectory）或输入改值后经 settings:patch 写回
 * （ADR §7.2：TS 不猜目录）。
 */
import { Btn, FieldRow, Progress, Switch } from '../../../ui/primitives'
import { DirField } from '../../../ui/DirField'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type { DownloadWorkspace } from '../hooks/useDownloadWorkspace'
import { QualityList } from './QualityList'

export function DownloadForm({
  workspace,
  api
}: {
  workspace: DownloadWorkspace
  api: SubtitleApi
}) {
  const {
    url,
    setUrl,
    pasteUrl,
    probing,
    saveDir,
    setSaveDirDraft,
    commitSaveDir,
    detect,
    withSubs,
    setWithSubs,
    withDanmaku,
    setWithDanmaku,
    selectedProgress,
    canStart,
    submitByEnter,
    addDownload,
    probeTitle
  } = workspace

  return (
    <div className="card dl-form">
      <div className="card-title">任务输入</div>
      <div className="card-caption">链接 → 检测画质 → 加入并行队列；下载自动打包独立文件夹</div>
      <div className="form-divider" />

      <FieldRow label="视频链接">
        <input
          className="input"
          type="text"
          value={url}
          placeholder="粘贴视频链接（支持 B 站 / YouTube 等）"
          spellCheck={false}
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submitByEnter()
          }}
        />
        <Btn small icon="paste" className="dl-btn-paste" onClick={() => void pasteUrl()}>
          粘贴
        </Btn>
      </FieldRow>

      <FieldRow
        label="保存位置"
        note={saveDir ? '改动将写回 Python 设置（已记住）' : '读取 Python 设置失败；留空时由服务端按默认目录保存'}
      >
        <DirField
          api={api}
          label="保存位置"
          value={saveDir}
          onChange={setSaveDirDraft}
          onPick={(path) => void commitSaveDir(path)}
          onCommit={(path) => void commitSaveDir(path)}
          placeholder="保存目录（来自设置 dirs.download）"
        />
      </FieldRow>

      <div className="hrow">
        <span className="field-label">可用画质</span>
        {probeTitle ? (
          <span className="dl-probe-title" title={probeTitle}>
            {probeTitle}
          </span>
        ) : null}
        <span className="grow" />
        <Btn small primary icon="search" className="dl-btn-detect" disabled={probing} onClick={() => void detect()}>
          检测画质
        </Btn>
      </div>

      <QualityList workspace={workspace} />

      <div className="hrow">
        <span className="field-note">同时下载字幕（博主上传 + 自动生成，自动转 SRT）</span>
        <Switch
          checked={withSubs}
          onChange={setWithSubs}
          title="下载可用字幕并自动转 SRT；字幕失败不阻断视频"
        />
        <span className="switch-state">{withSubs ? 'On' : 'Off'}</span>
      </div>

      <div className="hrow">
        <span className="field-note">同时下载弹幕 JSON（YouTube 直播聊天回放，落盘「视频名_弹幕.live_chat.json」）</span>
        <Switch
          checked={withDanmaku}
          onChange={setWithDanmaku}
          title="下载直播聊天弹幕 JSON 到视频文件夹，可在「字幕编辑」中导入；无聊天回放或失败不阻断视频"
        />
        <span className="switch-state">{withDanmaku ? 'On' : 'Off'}</span>
      </div>

      <div className="hrow">
        <Progress value={selectedProgress.pct} className="grow" />
        <span className="field-note dl-pct">{selectedProgress.label}</span>
        <Btn primary icon="download" className="dl-btn-add" disabled={!canStart || probing} onClick={() => void addDownload()}>
          加入并行下载
        </Btn>
      </div>
    </div>
  )
}
