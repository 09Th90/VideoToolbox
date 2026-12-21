/** B 站投稿任务卡片（由自动化页装配）。 */
import type { AutomationController } from '../use-automation'

interface AutomationBiliCardProps {
  readonly controller: AutomationController
}

export function AutomationBiliCard({ controller }: AutomationBiliCardProps) {
  const {
    busyNow,
    videoPath,
    setVideoPath,
    title,
    setTitle,
    desc,
    setDesc,
    tagsText,
    setTagsText,
    tidText,
    setTidText,
    cover,
    setCover,
    plan,
    statusText,
    logs,
    handlePickVideo,
    handlePickMaterial,
    handlePickCover,
    handleClearForm,
    handleDryRun,
    handleFakeSubmit,
    handleClearLogs
  } = controller

  return (
          <div className="card au-card au-card-2">
            <div className="card-title au-card-title">B 站投稿任务</div>
            <p className="au-note au-note-2">
              填任务（或点「从 视频信息.txt 读取」一键带入视频所在目录里的物料）→ 开始投稿。默认演练模式（只识别不真点），确认无误后再切「真跑」。
            </p>

            <div className="au-row au-row-video">
              <label className="au-label" htmlFor="au-video">视频</label>
              <input
                id="au-video"
                className="input au-video"
                value={videoPath}
                onChange={(event) => setVideoPath(event.target.value)}
                placeholder="视频文件完整路径"
                spellCheck={false}
              />
              <button type="button" className="btn au-btn-video" onClick={() => void handlePickVideo()} disabled={busyNow}>
                浏览…
              </button>
              <button type="button" className="btn au-btn-matdir" onClick={() => void handlePickMaterial()} disabled={busyNow}>
                从 视频信息.txt 读取
              </button>
            </div>

            <div className="au-row au-row-title">
              <label className="au-label" htmlFor="au-title">标题</label>
              <input
                id="au-title"
                className="input au-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="稿件标题"
                spellCheck={false}
              />
            </div>

            <div className="au-row au-row-desc">
              <label className="au-label au-label-desc" htmlFor="au-desc">简介</label>
              <textarea
                id="au-desc"
                className="input au-desc"
                value={desc}
                onChange={(event) => setDesc(event.target.value)}
                placeholder="简介（可留空）"
                spellCheck={false}
              />
            </div>

            <div className="au-row au-row-tags">
              <label className="au-label" htmlFor="au-tags">标签</label>
              <input
                id="au-tags"
                className="input au-tags"
                value={tagsText}
                onChange={(event) => setTagsText(event.target.value)}
                placeholder="标签，逗号分隔"
                spellCheck={false}
              />
            </div>

            <div className="au-row au-row-tid">
              <label className="au-label" htmlFor="au-tid">分区</label>
              <input
                id="au-tid"
                className="input au-tid"
                type="number"
                min={0}
                value={tidText}
                onChange={(event) => setTidText(event.target.value)}
                placeholder="分区 tid"
              />
              <input
                className="input au-cover-status"
                value={cover}
                readOnly
                placeholder="（未检测）"
                spellCheck={false}
              />
              <button type="button" className="btn au-btn-cover2" onClick={() => void handlePickCover()} disabled={busyNow}>
                检测分区
              </button>
              <button type="button" className="btn au-btn-clear-form" onClick={handleClearForm}>
                清空表单
              </button>
            </div>

            <div className="au-row au-row-topic">
              <label className="au-label" htmlFor="au-topic">话题</label>
              <input
                id="au-topic"
                className="input au-topic"
                value={cover}
                onChange={(event) => setCover(event.target.value)}
                placeholder="封面路径（可选）"
                spellCheck={false}
              />
            </div>

            <div className="au-row au-row-actions">
              <button type="button" className="btn au-btn-dry" onClick={() => void handleDryRun()} disabled={busyNow}>
                投稿演练
              </button>
              <button type="button" className="btn au-btn-clear" onClick={handleClearLogs}>
                清空日志
              </button>
              <button type="button" className="btn btn-primary au-btn-submit" onClick={() => void handleFakeSubmit()} disabled={busyNow}>
                假服务投稿
              </button>
              <span className="au-mode-caption">演练模式（只识别不真点）</span>
              <span className="au-switch"><span className="au-switch-dot" /><span>演练</span></span>
            </div>

            <div className="au-progress">
              <span className="au-progress-fill" style={{ width: plan && plan.ready ? '100%' : '0%' }} />
            </div>
            <p className="au-status">{statusText}</p>

            <div className="au-log">
              {logs.length === 0 ? (
                <div className="au-preview-empty">等待自检 / 抓帧 / 键鼠模拟 / 演练结果…</div>
              ) : (
                logs.map((entry, index) => (
                  <div className={`au-log-line au-${entry.tone}`} key={index}>
                    <span className="au-log-time">[{entry.at}]</span> {entry.text}
                  </div>
                ))
              )}
            </div>

            <button type="button" className="btn au-btn-clearlog2" onClick={handleClearLogs}>
              清空日志
            </button>
          </div>
  )
}
