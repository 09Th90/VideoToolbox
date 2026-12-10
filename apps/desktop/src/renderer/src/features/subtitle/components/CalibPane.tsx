// @version 4.22.5

import { Btn, Combo, LogView, Progress, Switch } from '../../../ui/primitives'
import type { SubtitleWorkspace } from '../hooks/useSubtitleWorkspace'

/**
 * 字幕校准：对齐原版 calib 工作台（输入 / 输出 / 片源模式与选项 / 作业控制）。
 *
 * - 机械校准走 `calibRun`（subtitle:calib/run）；AI Agent 模式走 `calibAgent` 托管工作流；
 * - 高级项（思考 / 联网 / 强度 / 分块 / token 预算 / 集群）由引擎设置仓库持有，
 *   单次作业不随参数覆盖；页面只提示口径，不伪造对应开关。
 */
export function CalibPane({ workspace }: { workspace: SubtitleWorkspace }) {
  const modes = workspace.modes.map((mode) => ({ value: mode.key, label: mode.label }))
  const busy = workspace.busy.calib
  const lineage = workspace.calibLineage
  const summary = workspace.calibSummary
  const stateLabels: Record<string, string> = {
    NEW: '未校准',
    R1_DONE: '一校完成',
    R2_DONE: '二校完成',
    COMPLETE: '已完成（含总结）'
  }
  const latestDone = lineage ? [...lineage.rounds].reverse().find((round) => round.status === 'done') : undefined
  const activeRound = lineage?.rounds.find((round) => round.status === 'running')
  const primaryLabel =
    lineage?.state === 'NEW'
      ? '开始一校'
      : lineage?.state === 'R1_DONE'
        ? '继续二校'
        : lineage?.state === 'R2_DONE'
          ? '生成总结'
          : '重跑总结'
  const primaryAction = () => {
    if (lineage?.state === 'COMPLETE') return workspace.forceRerunCalib('SUMMARY')
    return workspace.startCalibLineage()
  }
  const baseName = (full: string) => full.split(/[\\/]/).pop() ?? full

  return (
    <>
      <p className="tab-caption">
        调用 calib_core 校准引擎做名词级术语校准（根目录单文件为生成物/同步载体）；序号 / 时间轴 / 空行 / 换行 / BOM 一字不动
      </p>

      <h3 className="calib-section">字幕文件（.srt）</h3>

      <div className="calib-row">
        <input
          className="input grow"
          readOnly
          value={workspace.calibSrc}
          placeholder="选择 .srt 字幕文件"
        />
        <Btn icon="folder" onClick={() => void workspace.calibPickIn()}>
          浏览…
        </Btn>
      </div>

      <div className="calib-row">
        <input
          className="input grow"
          readOnly
          value={workspace.calibOut}
          placeholder="留空自动：一校 原名.calib.srt / 二校 原名.calib2.srt（重名自动加序号）"
        />
        <Btn icon="save" onClick={() => void workspace.calibPickOut()}>
          浏览…
        </Btn>
      </div>

      <h3 className="calib-section">片源模式与选项</h3>

      <div className="calib-mode-row">
        <span className="field-label">片源模式</span>
        <Combo value={workspace.calibMode} options={modes} onChange={workspace.setCalibMode} />
      </div>

      <label className="calib-switch-row">
        <span className="calib-switch-text">修正英文/参考行（--fix-en，仅双语模式生效）</span>
        <Switch
          checked={workspace.calibFixEn}
          onChange={workspace.setCalibFixEn}
          disabled={busy}
        />
        <span className="calib-switch-state">{workspace.calibFixEn ? 'On' : 'Off'}</span>
      </label>

      <label className="calib-switch-row">
        <span className="calib-switch-text">生成改动对照报告（同名 .md）</span>
        <Switch
          checked={workspace.calibReport}
          onChange={workspace.setCalibReport}
          disabled={busy}
        />
        <span className="calib-switch-state">{workspace.calibReport ? 'On' : 'Off'}</span>
      </label>

      <label className="calib-switch-row">
        <span className="calib-switch-text">仅统计术语命中，不写输出文件</span>
        <Switch
          checked={workspace.calibStatsOnly}
          onChange={workspace.setCalibStatsOnly}
          disabled={busy}
        />
        <span className="calib-switch-state">{workspace.calibStatsOnly ? 'On' : 'Off'}</span>
      </label>

      <label className="calib-switch-row">
        <span className="calib-switch-text">AI 校准（Agent 级，接入你自己的 AI 辅助校准）</span>
        <Switch
          checked={workspace.calibAgentMode}
          onChange={workspace.setCalibAgentMode}
          disabled={busy}
        />
        <span className="calib-switch-state">{workspace.calibAgentMode ? 'On' : 'Off'}</span>
      </label>

      <p className="calib-agent-hint">
        开启后 = 让 AI 基于校准脚本逐块复校：只改文字，不动时间轴与格式
      </p>

      {lineage ? (
        <section className="calib-v3" aria-label="v3 谱系与总结">
          <div className="calib-row">
            <span className="field-label">谱系</span>
            <span className="dim nowrap" style={{ fontSize: 12 }} id="calibLineageBadge">
              {stateLabels[lineage.state] ?? lineage.state} · rev {lineage.revision} ·{' '}
              {latestDone?.outPath ? `产物：${baseName(latestDone.outPath)}` : '产物：源文件'}
            </span>
          </div>

          <div className="calib-actions">
            {lineage.driving ? (
              <Btn icon="close" onClick={() => void workspace.cancelCalibLineage()}>
                取消本轮
              </Btn>
            ) : (
              <Btn primary icon="play" onClick={() => void primaryAction()}>
                {primaryLabel}
              </Btn>
            )}
            {lineage.recoverable.length > 0 ? (
              <Btn icon="history" onClick={() => void workspace.resumeCalibLineage()}>
                继续上次
              </Btn>
            ) : null}
            <Btn icon="sync" onClick={() => void workspace.forceRerunCalib('R1')}>
              强制重校…
            </Btn>
          </div>

          {workspace.calibV3Error ? <p className="field-note">{workspace.calibV3Error}</p> : null}

          <div className="calib-style-row">
            <span>轮次：{activeRound ? activeRound.round : lineage.driving ? '…' : '—'}</span>
            <span>块：{lineage.digest ? `${lineage.digest.chunksDone}/${lineage.digest.chunksTotal}` : '—'}</span>
            <span>
              digest：{lineage.digest ? `确认 ${lineage.digest.confirmed} · 未决 ${lineage.digest.unresolved}` : '—'}
            </span>
          </div>

          <details className="calib-fold">
            <summary>工具时间线与拒绝原因</summary>
            <LogView entries={workspace.logs.calib} height={140} />
          </details>

          {summary ? (
            <div className="calib-summary-card" id="calibSummaryCard">
              <h3 className="calib-section">{summary.title}</h3>
              <p className="field-note" id="calibSummaryTags">
                {summary.tags.join(' / ')}
              </p>
              <p className="dim" style={{ fontSize: 12 }}>
                {summary.synopsis}
              </p>
              <details className="calib-fold">
                <summary>章节（{summary.chapters.length}）</summary>
                <ul>
                  {summary.chapters.map((chapter, index) => (
                    <li key={index}>
                      {chapter.chapter_title}：{chapter.chapter_digest}
                      {chapter.degraded ? '（降级）' : ''}
                    </li>
                  ))}
                </ul>
              </details>
              <details className="calib-fold" open>
                <summary>10 分段</summary>
                <ol>
                  {summary.segments10.map((segment, index) => (
                    <li key={index}>
                      {segment.label}（cue {segment.startCue + 1}–{segment.endCue}）
                    </li>
                  ))}
                </ol>
              </details>
              {summary.termSuggestions.length > 0 ? (
                <details className="calib-fold">
                  <summary>术语建议（{summary.termSuggestions.length}）</summary>
                  <ul>
                    {summary.termSuggestions.map((term, index) => (
                      <li key={index}>
                        {term.wrong} → {term.canonical}（{term.tier}）
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {summary.blockers.length > 0 ? <p className="field-note">阻塞：{summary.blockers.join('；')}</p> : null}
              <div className="calib-actions">
                <Btn icon="copy" onClick={() => void workspace.copyCalibSummary()}>
                  一键复制
                </Btn>
                <Btn icon="folder" onClick={() => void workspace.openCalibSummaryFile()}>
                  {baseName(summary.path)}
                </Btn>
              </div>
            </div>
          ) : null}

          <details className="calib-fold">
            <summary>轮次历史（{lineage.rounds.length}）</summary>
            <ul>
              {lineage.rounds.map((round) => (
                <li key={round.runId}>
                  {round.round} · {round.status}
                  {round.forced ? ' · 强制' : ''}
                  {round.blockerCode ? ` · ${round.blockerCode}` : ''}
                </li>
              ))}
            </ul>
          </details>
        </section>
      ) : null}

      <div className="calib-actions">
        <Btn icon="history" onClick={workspace.refreshCalib}>
          刷新
        </Btn>
        <Btn
          icon="sync"
          disabled={busy || !workspace.hasCalibOutput}
          onClick={() => void workspace.calibAgain()}
        >
          再次校准（二校）
        </Btn>
        <Btn
          primary
          icon="play"
          disabled={busy}
          onClick={() => void workspace.runCalib()}
        >
          开始校准
        </Btn>
        <Btn
          icon="document"
          className="btn-summary"
          disabled={busy || workspace.summaryBusy}
          onClick={() => void workspace.runSummary()}
        >
          {workspace.summaryBusy ? '总结中…' : '总结'}
        </Btn>
        {busy ? (
          <Btn icon="close" onClick={() => void workspace.calibCancel()}>
            取消
          </Btn>
        ) : null}
      </div>

      {workspace.summaryError ? <p className="field-note">总结失败：{workspace.summaryError}</p> : null}

      {workspace.summary ? (
        <section className="calib-summary-card" aria-label="发布总结">
          <h3 className="calib-section">发布总结 · 时间轴 / 标签 / 标题</h3>
          <p className="field-note">{workspace.summary.title}</p>
          <p className="dim" style={{ fontSize: 12 }}>
            标签：{workspace.summary.tags.join(' / ')}
          </p>
          <ol className="calib-summary-timeline">
            {workspace.summary.chapters.map((chapter) => (
              <li key={chapter.start + chapter.label}>
                <span className="t">{chapter.start}</span>
                {chapter.label}
              </li>
            ))}
          </ol>
          {workspace.summary.warnings.length ? (
            <p className="field-note">规则提示：{workspace.summary.warnings.join('；')}</p>
          ) : null}
          <div className="calib-actions">
            <Btn icon="copy" onClick={() => void workspace.copySummary()}>
              一键复制
            </Btn>
            <Btn icon="folder" onClick={() => void workspace.openSummaryFile()}>
              打开总结文件
            </Btn>
          </div>
        </section>
      ) : null}

      <div className="calib-style-row">
        <span>本轮风格：—</span>
        <span>不动点：—</span>
      </div>

      {busy || workspace.calibProgress > 0 ? (
        <div className="calib-progress-row">
          <Progress value={workspace.calibProgress} className="grow" />
          <span className="dim nowrap" style={{ fontSize: 12 }} id="calibStage">
            {workspace.calibStage}
          </span>
        </div>
      ) : null}

      {workspace.calibJobId ? (
        <div className="field-note">
          作业：{workspace.calibJobId} · 状态：{workspace.calibJobState}
        </div>
      ) : null}

      <div className="calib-log-head">
        <h3 className="calib-log-title">校准日志</h3>
        <Btn
          icon="folder"
          disabled={!workspace.hasCalibOutput && !workspace.calibOut && !workspace.calibSrc}
          onClick={() => void workspace.openCalibOutputDir()}
        >
          打开输出目录
        </Btn>
      </div>
      {workspace.logs.calib.length ? (
        <LogView entries={workspace.logs.calib} height={170} />
      ) : (
        <p className="calib-log-empty">暂无日志 · 开始校准后在这里显示运行记录</p>
      )}

      <p className="calib-advanced-note">
        思考 / 联网 / 强度 / 分块 / token / 集群等高级项由引擎设置仓库持有，单次作业不覆盖；模型服务见「设置 → 全局 AI」，思考强度与分块等见「设置 → AI 校准」。
      </p>
    </>
  )
}
