
/**
 * 切片表单：源视频槽 + 切分输入 + 模式 / 校验 + 输出目录 + 开始切片。
 *
 * 契约裁剪：无「解析预览」按钮与段表预览（冻结 op 集无解析 op），
 * 输入语法 / 越界等解析错误由 split-run 信封原样回传；运行中可取消（统一 Job）。
 */
import { Btn, Combo, FieldRow, Progress } from '../../../ui/primitives'
import { FileSlot } from '../../../ui/FileSlot'
import { DirField } from '../../../ui/DirField'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type { FeatureShellContext } from '../../../app/feature-types'
import type { SplitRunMode, SplitSpecMode, SplitVerifyMode, SplitWorkspace } from '../hooks/useSplitWorkspace'

const SPEC_MODES: Array<{ value: string; label: string }> = [
  { value: 'auto', label: '自动识别（时间点 / 时长）' },
  { value: 'points', label: '时间点（HH:MM:SS）' },
  { value: 'durations', label: '时长（xHyMzS）' }
]

const RUN_MODES: Array<{ value: string; label: string }> = [
  { value: 'copy', label: '无损快切（推荐，秒级完成）' },
  { value: 'auto', label: '自动（快切校验不过就重编码）' },
  { value: 'encode', label: '精确重编码（切点严格对齐，慢）' }
]

const VERIFY_MODES: Array<{ value: string; label: string }> = [
  { value: 'quick', label: '快速校验（默认）' },
  { value: 'full', label: '完整校验（更慢，逐段全解码）' }
]

const COMPANION_MODES: Array<{ value: string; label: string }> = [
  { value: 'on', label: '同步切分同名字幕 / 弹幕（默认）' },
  { value: 'off', label: '不切分（仅视频）' }
]

export function SplitForm({
  workspace,
  api,
  shell
}: {
  workspace: SplitWorkspace
  api: SubtitleApi
  shell: FeatureShellContext | null
}) {
  const { busy, canceling, run, cancel, progress } = workspace

  return (
    <>
      <div className="card">
        <div className="card-title">源视频</div>
        <div className="card-caption">mp4 / mkv / webm / mov 等；点槽位可重新选择，换源会清空旧结果</div>
        <FileSlot
          api={api}
          dialogTitle="选择要切片的视频"
          hint="拖入要切片的视频，或点击这里选择"
          kind="video"
          value={workspace.file}
          onChange={workspace.setFile}
          onNotify={workspace.notify}
          resolveDroppedFile={shell?.filePathForDroppedFile}
          disabled={busy}
        />
      </div>

      <div className="card">
        <div className="card-title">切片参数</div>
        <div className="card-caption">同一份输入里别混用两种语法；每段最少 1 秒</div>
        <FieldRow label="输入方式">
          <Combo
            value={workspace.specMode}
            options={SPEC_MODES}
            onChange={(value) => workspace.setSpecMode(value as SplitSpecMode)}
          />
        </FieldRow>
        <textarea
          className="input sp-spec-input"
          value={workspace.specText}
          placeholder={'时间点：00:00:00, 01:00:00, 02:00:00\n或时长：1h, 1h（也支持 1h30m / 90m / 45s）'}
          spellCheck={false}
          disabled={busy}
          onChange={(event) => workspace.setSpecText(event.target.value)}
          rows={3}
        />
        <FieldRow label="切分模式">
          <Combo
            value={workspace.runMode}
            options={RUN_MODES}
            onChange={(value) => workspace.setRunMode(value as SplitRunMode)}
            title="无损快切切点会对齐到关键帧（相邻段可能差/重叠 ≤1 个 GOP）；要严格对齐请选精确重编码"
          />
        </FieldRow>
        <FieldRow label="可播校验">
          <Combo
            value={workspace.verify}
            options={VERIFY_MODES}
            onChange={(value) => workspace.setVerify(value as SplitVerifyMode)}
            title="每段产出都要通过「有视频流 + 时长对得上 + 片头片尾解码抽检」才能进入结果"
          />
        </FieldRow>
        <FieldRow label="附带文件">
          <Combo
            value={workspace.withCompanions ? 'on' : 'off'}
            options={COMPANION_MODES}
            onChange={(value) => workspace.setWithCompanions(value === 'on')}
            title="同目录下与源视频同名的 .srt 字幕与弹幕 JSON 随每段视频一起切分：删去段外内容，时间轴整体前移到 00:00:00 起"
          />
        </FieldRow>
      </div>

      <div className="card">
        <div className="card-title">输出</div>
        <div className="card-caption">留空则输出到素材所在目录下自动创建的「源文件名_split」文件夹；填写或选择后会记住，下次自动沿用</div>
        <DirField
          api={api}
          label="输出文件夹"
          value={workspace.outDir}
          onChange={workspace.setOutDir}
          placeholder="留空则输出到素材所在目录 <文件名>_split"
          disabled={busy}
        />
      </div>

      <div className="hrow sp-run-row">
        <Progress value={progress.pct} className="grow" />
        <span className="field-note">{busy ? progress.label || '正在切片…' : ''}</span>
        {busy ? (
          <Btn disabled={canceling} onClick={() => void cancel()}>
            {canceling ? '正在取消…' : '取消切片'}
          </Btn>
        ) : null}
        <Btn primary disabled={busy} onClick={() => void run()}>
          开始切片
        </Btn>
      </div>
    </>
  )
}
