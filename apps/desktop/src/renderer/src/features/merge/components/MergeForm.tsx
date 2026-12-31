
/**
 * 音画合并表单：自动配对 / 手动合并两条路（Qt merge/page.py 同款文案）。
 *
 * 契约裁剪 2：无「扫描配对」预览 op —— 自动模式直接「开始合成」，由服务内部
 * scan_media + smart_pair 扫描配对；selection 恒空（只合成 perfect/duration，
 * 强制开关才含 name_only），此语义在卡片说明里注明。
 */
import { Btn, Combo, FieldRow, Progress, Segmented, Switch } from '../../../ui/primitives'
import { FileSlot } from '../../../ui/FileSlot'
import { DirField } from '../../../ui/DirField'
import { MergePreviewCard } from './MergePreviewCard'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type { FeatureShellContext } from '../../../app/feature-types'
import type { AssModeValue, MergeMode, MergeWorkspace } from '../hooks/useMergeWorkspace'

const ASS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'burn', label: '烧录为硬字幕' },
  { value: 'mkv', label: '封装为 MKV' },
  { value: 'ignore', label: '忽略' }
]

const MODE_ITEMS: Array<{ value: string; label: string }> = [
  { value: 'auto', label: '自动配对' },
  { value: 'manual', label: '手动合并' }
]

export function MergeForm({
  workspace,
  api,
  shell
}: {
  workspace: MergeWorkspace
  api: SubtitleApi
  shell: FeatureShellContext | null
}) {
  return (
    <>
      <div className="mg-seg">
        <Segmented
          value={workspace.mode}
          items={MODE_ITEMS}
          onChange={(value) => workspace.setMode(value as MergeMode)}
        />
      </div>

      {workspace.mode === 'auto' ? (
        <AutoMergeForm workspace={workspace} api={api} />
      ) : (
        <ManualMergeForm workspace={workspace} api={api} shell={shell} />
      )}
    </>
  )
}

function AutoMergeForm({ workspace, api }: { workspace: MergeWorkspace; api: SubtitleApi }) {
  const { busy, run } = workspace
  return (
    <>
      <div className="card">
        <div className="card-title">输入 / 输出文件夹</div>
        <div className="card-caption">输出留空则默认写入「输入文件夹\合成结果」；目录填写或选择后会记住，下次自动沿用</div>
        <FieldRow label="输入文件夹">
          <DirField
            api={api}
            label="输入文件夹"
            value={workspace.inputDir}
            onChange={workspace.setInputDir}
            placeholder="要扫描配对的文件夹（必填）"
            disabled={busy}
          />
        </FieldRow>
        <FieldRow label="输出文件夹">
          <DirField
            api={api}
            label="输出文件夹"
            value={workspace.outDir}
            onChange={workspace.setOutDir}
            placeholder="留空默认写入「输入文件夹\合成结果」"
            disabled={busy}
          />
        </FieldRow>
      </div>

      <div className="card">
        <div className="card-title">配对选项</div>
        <div className="card-caption">
          开始合成时由服务扫描输入目录并自动配对（视频 + m4a/weba + srt/ass）；
          只合成完美 / 时长匹配项，勾选强制后才包含「仅同名」
        </div>
        <FieldRow label="ASS 字幕处理">
          <Combo
            value={workspace.assMode}
            options={ASS_OPTIONS}
            onChange={(value) => workspace.setAssMode(value as AssModeValue)}
          />
        </FieldRow>
        <div className="hrow">
          <span className="field-note">同名但时长不一致也强制合成</span>
          <Switch checked={workspace.force} onChange={workspace.setForce} disabled={busy} />
        </div>
      </div>

      <MergePreviewCard workspace={workspace} />

      <RunRow
        workspace={workspace}
        idPrefix="auto"
        idleLabel="开始合成"
        onRun={() => void run()}
      />
    </>
  )
}

function ManualMergeForm({
  workspace,
  api,
  shell
}: {
  workspace: MergeWorkspace
  api: SubtitleApi
  shell: FeatureShellContext | null
}) {
  const { busy, run, subtitleNote } = workspace
  return (
    <>
      <div className="card">
        <div className="card-title">拖入文件</div>
        <div className="card-caption">从资源管理器拖到槽位，或点击选择</div>
        <FileSlot
          api={api}
          dialogTitle="选择视频文件"
          hint="视频（必填）"
          kind="video"
          value={workspace.video}
          onChange={workspace.setVideo}
          onNotify={workspace.notify}
          resolveDroppedFile={shell?.filePathForDroppedFile}
          disabled={busy}
        />
        <FileSlot
          api={api}
          dialogTitle="选择音频文件"
          hint="音频（必填）"
          kind="audio"
          value={workspace.audio}
          onChange={workspace.setAudio}
          onNotify={workspace.notify}
          resolveDroppedFile={shell?.filePathForDroppedFile}
          disabled={busy}
        />
        <FileSlot
          api={api}
          dialogTitle="选择字幕文件"
          hint="字幕（可选，srt / ass）"
          kind="subtitle"
          value={workspace.subtitle}
          onChange={workspace.setSubtitle}
          onNotify={workspace.notify}
          resolveDroppedFile={shell?.filePathForDroppedFile}
          disabled={busy}
        />
        {subtitleNote ? <div className="field-note">{subtitleNote}</div> : null}
      </div>

      <div className="card">
        <div className="card-title">合并选项</div>
        <div className="card-caption">音频非 AAC 自动转 AAC 192k；视频装不进 mp4 时自动改用 H.264 重编码重试</div>
        <FieldRow label="ASS 字幕处理">
          <Combo
            value={workspace.manualAssMode}
            options={ASS_OPTIONS}
            onChange={(value) => workspace.setManualAssMode(value as AssModeValue)}
          />
        </FieldRow>
        <FieldRow label="输出文件夹" note="留空则输出到视频所在文件夹；填写后会记住">
          <DirField
            api={api}
            label="输出文件夹"
            value={workspace.manualOutDir}
            onChange={workspace.setManualOutDir}
            placeholder="留空则输出到视频所在文件夹"
            disabled={busy}
          />
        </FieldRow>
      </div>

      <MergePreviewCard workspace={workspace} />

      <RunRow
        workspace={workspace}
        idPrefix="manual"
        idleLabel="开始合并"
        onRun={() => void run()}
      />
    </>
  )
}

function RunRow({
  workspace,
  idPrefix,
  idleLabel,
  onRun
}: {
  workspace: MergeWorkspace
  idPrefix: string
  idleLabel: string
  onRun: () => void
}) {
  const { busy, progress, preview } = workspace
  const summary = preview?.summary ?? null
  const confirmBlocked = summary !== null && (summary.blocked > 0 || summary.executable === 0)
  const label = summary
    ? confirmBlocked
      ? '存在阻断项'
      : `确认合并（${summary.executable} 对）`
    : idleLabel
  const idleNote = busy
    ? progress.label || (preview ? '' : '正在探测配对摘要…')
    : summary
      ? confirmBlocked
        ? `预览有 ${summary.blocked} 对阻断，请修正输入`
        : '核对上方预览后点击确认；执行时会重新探测'
      : ''
  return (
    <div className="hrow mg-run-row" data-phase={idPrefix}>
      <Progress value={progress.pct} className="grow" />
      <span className="field-note">{idleNote}</span>
      <Btn primary disabled={busy || confirmBlocked} onClick={onRun}>
        {label}
      </Btn>
    </div>
  )
}
