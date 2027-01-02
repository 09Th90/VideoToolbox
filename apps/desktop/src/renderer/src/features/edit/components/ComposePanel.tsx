
/**
 * 内嵌字幕面板（复用共享 compose:run 契约；不 import 兄弟积木）。
 *
 * 视频 = 当前编辑的视频；soft / mkv 字幕 = 当前编辑的字幕文件（未保存时提示先保存，
 * 渲染层无 fs）。
 * burn（硬字幕重编码）= 合成前用 edit:save(export-ass) 把「当前字幕 + 当前样式」
 * 实时渲染成一份临时 ASS（与预览同一份 render_ass），再由主进程烧录并在合成后清理，
 * 不再套 compose-core 里写死的 SRT 默认样式（契约裁剪记入 README）。
 * 宿主 api 由页面注入（唯一 IPC 边界仍是积木 api.ts）。
 *
 * 输出位置按「文件夹 + 自动文件名」两行填写：文件夹留空 = 服务默认
 * data/agent_out/<时间戳>/；文件名默认 `<视频名>.composed.<mp4|mkv>`，
 * 扩展名始终跟随合成模式（soft / burn = .mp4，mkv = .mkv）。
 */
import { Btn, Combo, LogView, Modal, Progress } from '../../../ui/primitives'
import { DirField } from '../../../ui/DirField'
import type { SubtitleApi } from '../../../../../shared/contracts/ipc-api'
import type { EditorWorkspace } from '../hooks/useEditorWorkspace'
import { autoComposeName, composeOutPath, pickMediaFile } from '../api'
import { canRunComposeAction, describeSoftPackSource } from '../compose-model'

const MODES = [
  { value: 'soft', label: '软字幕封装（MP4，字幕可开关）' },
  { value: 'burn', label: '硬字幕重编码（MP4，字幕烧进画面）' },
  { value: 'mkv', label: '多轨 MKV（软字幕封装，container=mkv）' }
]

const PHASE_LABEL: Record<string, string> = {
  idle: '等待输入',
  'waiting-host': '等待宿主 compose:run',
  ready: '已就绪',
  running: '运行中',
  success: '成功',
  partial: '失败（可能留下半成品）',
  failed: '失败'
}

const QUALITY_PRESETS = [
  { value: 'balanced', label: '均衡推荐（H.264 / CRF 22 / medium，兼容性最佳）' },
  { value: 'high', label: '高清锐利（H.264 / CRF 19 / medium，字幕边缘更清晰）' },
  { value: 'small', label: '极致压缩（H.265 / CRF 24 / medium，体积约减半）' },
  { value: 'fast-nvenc', label: '极速硬编（HEVC NVENC / CQ 23 / p5，需 NVIDIA 显卡）' },
  { value: 'fast-h264-nvenc', label: '极速兼容（H.264 NVENC / CQ 23 / p5，需 NVIDIA 显卡）' },
  { value: 'custom', label: '自定义编码参数…' }
]

const ENCODER_OPTIONS = [
  { value: 'libx264', label: 'H.264 软编（libx264）' },
  { value: 'libx265', label: 'HEVC 软编（libx265）' },
  { value: 'nvenc', label: 'HEVC 硬编（NVENC）' },
  { value: 'h264_nvenc', label: 'H.264 硬编（NVENC）' }
]

const X_PRESET_OPTIONS = [
  { value: 'veryfast', label: 'veryfast（快）' },
  { value: 'faster', label: 'faster' },
  { value: 'fast', label: 'fast' },
  { value: 'medium', label: 'medium（默认均衡）' },
  { value: 'slow', label: 'slow（高压缩）' },
  { value: 'slower', label: 'slower' }
]

const NV_PRESET_OPTIONS = [
  { value: 'p1', label: 'p1（最快）' },
  { value: 'p3', label: 'p3（较快）' },
  { value: 'p4', label: 'p4（均衡）' },
  { value: 'p5', label: 'p5（默认高质量）' },
  { value: 'p6', label: 'p6（更高质量）' },
  { value: 'p7', label: 'p7（最高质量）' }
]

interface ComposePanelProps {
  open: boolean
  api: SubtitleApi
  workspace: EditorWorkspace
  onClose: () => void
}

export function ComposePanel({ open, api, workspace, onClose }: ComposePanelProps) {
  const inputs = workspace.composeInputs
  const status = workspace.composeStatus

  const pickAudio = async (): Promise<void> => {
    const result = await pickMediaFile(api, '选择音频', 'audio')
    if (result.canceled) return
    if (!result.ok || !result.path) {
      workspace.pushLog('compose', result.error || '选择音轨失败', 'err')
      return
    }
    if (result.kind !== 'audio') {
      workspace.pushLog('compose', '所选文件不是音频：' + result.path, 'warn')
      return
    }
    workspace.setComposeInput({ audio: result.path })
  }

  const isBurn = inputs.mode === 'burn'
  const qualityPreset = inputs.qualityPreset ?? 'balanced'
  const customEncoder = inputs.encoder ?? 'libx264'
  const isNvenc = customEncoder === 'nvenc' || customEncoder === 'h264_nvenc'
  const customCrf = inputs.crf ?? 22
  const customPreset = inputs.preset ?? (isNvenc ? 'p5' : 'medium')
  const customBitrate = inputs.bitrate ?? 0
  const customTenBit = inputs.tenBit === true
  const canTenBit = customEncoder === 'libx265' || customEncoder === 'nvenc'
  const autoName = autoComposeName(inputs.video, inputs.mode)
  // 未选文件夹时 out 交给服务默认生成，显示也必须回自动名，避免「看到的名字不生效」。
  const hasOutDir = Boolean(inputs.outDir.trim())
  const nameValue = hasOutDir ? inputs.outName || autoName : autoName
  const outPath = composeOutPath(inputs)
  const activeTrack = workspace.tracks.find((track) => track.id === workspace.activeTrackId) ?? null
  const subSourcePath = inputs.sub.trim() || workspace.meta?.path || ''
  const softSource = describeSoftPackSource(subSourcePath || null, activeTrack?.kind, workspace.tracks.length)
  const softAssAutoMkv = !isBurn && /\.ass$/i.test(subSourcePath)
  const subNote = isBurn
    ? '硬字幕：按编辑页当前内容（含未保存改动）与每条可见轨道的独立样式实时生成临时 ASS 烧录，与预览一致；合成结束自动清理。'
    : softSource.text

  /** 模式决定容器扩展名：自动名跟着模式走；手改过的名字只对齐扩展名。 */
  const changeMode = (next: 'soft' | 'burn' | 'mkv'): void => {
    const current = inputs.outName.trim()
    const previousAuto = autoComposeName(inputs.video, inputs.mode)
    if (!current || current === previousAuto) {
      workspace.setComposeInput({ mode: next, outName: '' })
      return
    }
    const ext = next === 'mkv' ? '.mkv' : '.mp4'
    workspace.setComposeInput({
      mode: next,
      outName: current.replace(/\.(mp4|mkv)$/i, '') + ext
    })
  }

  /** 失焦 / 回车把文件名补成与当前容器一致的扩展名（未选文件夹时文件名不生效）。 */
  const commitName = (): void => {
    if (!inputs.outDir.trim()) return
    const ext = inputs.mode === 'mkv' ? '.mkv' : '.mp4'
    const raw = nameValue.trim()
    if (!raw) return
    const fixed =
      raw
        .replace(/\.(mp4|mkv)$/i, '')
        .replace(/[<>:"/\\|?*]/g, '_')
        .replace(/[. ]+$/, '') + ext
    if (fixed !== inputs.outName) workspace.setComposeInput({ outName: fixed })
  }

  const composeCheck = canRunComposeAction(inputs, workspace.previewTracks, workspace.meta?.path ?? null)
  const canRun = workspace.composeReady && !workspace.busy.compose && composeCheck.ok

  return (
    <Modal open={open} title="内嵌字幕（软封装 copy / 硬字幕重编码）" onClose={onClose} width={560}>
      <p className="field-note">
        视频 + 当前字幕 + 可选音轨 → 单个容器；字幕用当前编辑的这份。
        {!workspace.videoPath ? '内嵌字幕需要一段视频：请先打开视频（Ctrl+O）。' : ''}
      </p>

      <div className="field-row">
        <span className="field-label">视频文件</span>
        <div className="ctl">
          <input className="input grow mono" readOnly value={inputs.video} placeholder="先打开视频（Ctrl+O）" />
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">字幕文件</span>
        <div className="ctl">
          <input
            className="input grow mono"
            readOnly
            value={isBurn ? (inputs.sub || '（当前编辑页字幕 + 当前样式，自动生成 ASS）') : inputs.sub}
            placeholder={isBurn ? '（当前编辑页字幕 + 当前样式，自动生成 ASS）' : '先保存当前字幕（内嵌需要字幕文件）'}
          />
        </div>
      </div>
      {subNote ? <p className={`field-note${!isBurn && softSource.invalid ? ' is-warn' : ''}`}>{subNote}</p> : null}
      {softAssAutoMkv ? (
        <p className="field-note is-warn">软封装 .ass 字幕将自动输出 .mkv 以保留软字幕（视频流不重编码）。</p>
      ) : null}

      <div className="field-row">
        <span className="field-label">音轨（可选）</span>
        <div className="ctl">
          <input className="input grow mono" readOnly value={inputs.audio} placeholder="可选独立音轨；非空时 Python 走 merge_pair" />
          <Btn icon="folder" onClick={() => void pickAudio()}>浏览…</Btn>
          {inputs.audio ? <Btn icon="trash" onClick={() => workspace.setComposeInput({ audio: '' })}>清除</Btn> : null}
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">合成模式</span>
        <div className="ctl">
          <Combo
            value={inputs.mode}
            options={MODES}
            onChange={(mode) => changeMode(mode as 'soft' | 'burn' | 'mkv')}
          />
        </div>
      </div>
      {isBurn ? (
        <>
          <div className="field-row">
            <span className="field-label">压缩预设</span>
            <div className="ctl">
              <Combo
                value={qualityPreset}
                options={QUALITY_PRESETS}
                onChange={(val) =>
                  workspace.setComposeInput({
                    qualityPreset: val as EditorWorkspace['composeInputs']['qualityPreset']
                  })
                }
              />
            </div>
          </div>
          {qualityPreset === 'custom' ? (
            <>
              <div className="field-row">
                <span className="field-label">编码器</span>
                <div className="ctl">
                  <Combo
                    value={customEncoder}
                    options={ENCODER_OPTIONS}
                    onChange={(val) => {
                      const nextEnc = val as NonNullable<EditorWorkspace['composeInputs']['encoder']>
                      const nextIsNv = nextEnc === 'nvenc' || nextEnc === 'h264_nvenc'
                      workspace.setComposeInput({
                        encoder: nextEnc,
                        preset: nextIsNv ? 'p5' : 'medium',
                        tenBit: nextEnc === 'libx265' || nextEnc === 'nvenc' ? customTenBit : false
                      })
                    }}
                  />
                </div>
              </div>
              <div className="field-row">
                <span className="field-label">{isNvenc ? '质量 CQ' : '质量 CRF'}</span>
                <div className="ctl">
                  <input
                    className="input grow"
                    type="number"
                    min={0}
                    max={51}
                    value={customCrf}
                    onChange={(event) => {
                      const n = Math.max(0, Math.min(51, Math.trunc(Number(event.target.value) || 0)))
                      workspace.setComposeInput({ crf: n })
                    }}
                  />
                  <span className="field-note">越小越清晰（18~26 常用）</span>
                </div>
              </div>
              <div className="field-row">
                <span className="field-label">编码预设</span>
                <div className="ctl">
                  <Combo
                    value={customPreset}
                    options={isNvenc ? NV_PRESET_OPTIONS : X_PRESET_OPTIONS}
                    onChange={(val) => workspace.setComposeInput({ preset: val })}
                  />
                </div>
              </div>
              <div className="field-row">
                <span className="field-label">码率上限</span>
                <div className="ctl">
                  <input
                    className="input grow"
                    type="number"
                    min={0}
                    max={200000}
                    step={500}
                    value={customBitrate}
                    onChange={(event) => {
                      const n = Math.max(0, Math.min(200000, Math.trunc(Number(event.target.value) || 0)))
                      workspace.setComposeInput({ bitrate: n })
                    }}
                  />
                  <span className="field-note">kbps（0 = 不封顶）</span>
                </div>
              </div>
              {canTenBit ? (
                <div className="field-row">
                  <span className="field-label">色深</span>
                  <div className="ctl">
                    <label className="field-note" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="checkbox"
                        checked={customTenBit}
                        onChange={(event) => workspace.setComposeInput({ tenBit: event.target.checked })}
                      />
                      启用 10-bit 输出（渐变断层更少，体积略优）
                    </label>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <p className="field-note">已启用自适应量化（aq-mode=3）、文字锐度保护与自动硬解；长片支持实时进度。</p>
          )}
        </>
      ) : null}

      <div className="field-row">
        <span className="field-label">输出文件夹</span>
        <div className="ctl">
          <DirField
            api={api}
            label="输出文件夹"
            value={inputs.outDir}
            onChange={(path) => workspace.setComposeInput({ outDir: path })}
            placeholder="留空 = 服务默认 data/agent_out/<时间戳>"
            onNotify={(text, tone) => workspace.pushLog('compose', text, tone)}
          />
          {inputs.outDir ? (
            <Btn icon="trash" onClick={() => workspace.setComposeInput({ outDir: '', outName: '' })}>清除</Btn>
          ) : null}
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">文件名</span>
        <div className="ctl">
          <input
            className="input grow mono"
            value={nameValue}
            disabled={!inputs.outDir.trim()}
            onChange={(event) => workspace.setComposeInput({ outName: event.target.value })}
            onBlur={commitName}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitName()
            }}
            placeholder={inputs.outDir ? '按视频名自动填写，可手改' : '先选输出文件夹'}
          />
          {inputs.outDir.trim() && inputs.outName ? (
            <Btn onClick={() => workspace.setComposeInput({ outName: '' })}>恢复自动</Btn>
          ) : null}
        </div>
      </div>

      {/* 说明独立成行：塞进 field-row 会作为第三个 flex 子项挤占控件宽度（文字压住输入框）。 */}
      <p className="field-note">
        {outPath
          ? `将输出：${outPath}`
          : '输出文件夹留空 = 服务默认 data/agent_out/<时间戳>/，文件名由服务按视频名生成。'}
        {outPath ? ' 扩展名按合成模式对齐。' : ''}
        {` soft / burn 输出 .mp4，mkv 输出 .mkv。`}
      </p>

      <div className={`sub-compose-status is-${status.phase}`}>
        <div className="sub-status-head">
          <strong>{status.label}</strong>
          <span className="sub-badge">{PHASE_LABEL[status.phase] || status.phase}</span>
        </div>
        {status.phase === 'running' || status.pct > 0 ? <Progress value={status.pct} /> : null}
        {status.message ? <div className="sub-status-message">{status.message}</div> : null}
        {status.result?.warnings?.length ? (
          <div className="sub-status-warnings">
            {status.result.warnings.map((warning, index) => (
              <div key={index} className="field-note is-warn">{warning}</div>
            ))}
          </div>
        ) : null}
        {status.result ? (
          <div className="sub-status-grid">
            <span>输出</span><span className="mono">{status.result.out || '—'}</span>
            <span>模式</span><span>{status.result.mode || inputs.mode}</span>
            <span>容器</span><span>{status.result.container || (inputs.mode === 'mkv' ? 'mkv' : 'mp4')}</span>
            <span>半成品</span><span>{status.result.partialOutput ? '是（不得当成功）' : '否'}</span>
          </div>
        ) : null}
      </div>

      <div className="hrow">
        <span className="field-note">失败或半成品都不会被标记成成功。</span>
        <span className="grow" />
        <Btn
          primary
          icon="play"
          disabled={!canRun}
          title={canRun ? undefined : workspace.composeReady ? composeCheck.reason : '等待宿主 compose:run'}
          onClick={() => void workspace.runCompose()}
        >
          开始合成
        </Btn>
      </div>

      <h3>合成日志</h3>
      <LogView entries={workspace.logs.compose} height={140} />
    </Modal>
  )
}