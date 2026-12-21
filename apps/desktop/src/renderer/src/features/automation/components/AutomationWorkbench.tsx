/** 内置浏览器 · 键鼠模拟 · 模板采集工作台卡片（由自动化页装配）。 */
import { QUICK_KEYS } from '../model'
import type { AutomationController } from '../use-automation'

interface AutomationWorkbenchProps {
  readonly controller: AutomationController
}

export function AutomationWorkbench({ controller }: AutomationWorkbenchProps) {
  const {
    sourceMode,
    handleSourceModeChange,
    liveInput,
    setLiveInput,
    busyNow,
    browserUrl,
    setBrowserUrl,
    browserVisible,
    canvasMode,
    setCanvasMode,
    previewRef,
    imgRef,
    capture,
    cropRect,
    templateName,
    setTemplateName,
    simX,
    setSimX,
    simY,
    setSimY,
    simText,
    setSimText,
    simKeys,
    setSimKeys,
    simWaitMs,
    setSimWaitMs,
    parsedX,
    parsedY,
    parsedWait,
    macros,
    setMacros,
    sourcePath,
    setSourcePath,
    shotSec,
    setShotSec,
    screenGrab,
    setScreenGrab,
    vision,
    probe,
    templateStatus,
    handleBrowserControl,
    handleBrowserNavigate,
    handleBrowserCapture,
    runInputAction,
    handleAddMacro,
    handleRunMacro,
    handleSaveTemplate,
    handleCanvasMouseDown,
    handleCanvasMouseMove,
    handleCanvasMouseUp,
    handlePickVideo,
    handleVision,
    handleProbe
  } = controller

  return (
          <div className="card au-card au-card-workbench">
            <div className="au-head-row">
              <div className="card-title au-card-title">内置浏览器 · 键鼠模拟 · 模板采集</div>
              <div className="au-mode-tabs" role="tablist" aria-label="工作模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === 'browser'}
                  className={`au-tab${sourceMode === 'browser' ? ' is-active' : ''}`}
                  onClick={() => handleSourceModeChange('browser')}
                >
                  内置浏览器
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceMode === 'vision'}
                  className={`au-tab${sourceMode === 'vision' ? ' is-active' : ''}`}
                  onClick={() => handleSourceModeChange('vision')}
                >
                  视频拆镜
                </button>
              </div>
              <label className="au-live-toggle" title="关闭为演练（仅记录日志）；开启后向内置浏览器发送真实键鼠事件">
                <input type="checkbox" checked={liveInput} onChange={(e) => setLiveInput(e.target.checked)} />
                <span>{liveInput ? '真跑模式' : '演练模式'}</span>
              </label>
            </div>

            {sourceMode === 'browser' ? (
              <>
                <div className="au-row au-browser-bar">
                  <button type="button" className="btn au-btn-nav" onClick={() => void handleBrowserControl('back')} disabled={busyNow} title="后退">
                    ←
                  </button>
                  <button type="button" className="btn au-btn-nav" onClick={() => void handleBrowserControl('forward')} disabled={busyNow} title="前进">
                    →
                  </button>
                  <button type="button" className="btn au-btn-nav" onClick={() => void handleBrowserControl('reload')} disabled={busyNow} title="刷新">
                    ↻
                  </button>
                  <input
                    className="input au-source"
                    value={browserUrl}
                    onChange={(event) => setBrowserUrl(event.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleBrowserNavigate()
                    }}
                    placeholder="输入目标网址，例如 https://member.bilibili.com/platform/upload/video/frame"
                    spellCheck={false}
                  />
                  <button type="button" className="btn btn-primary" onClick={() => void handleBrowserNavigate()} disabled={busyNow}>
                    跳转
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleBrowserControl(browserVisible ? 'hide' : 'show')}
                    disabled={busyNow}
                  >
                    {browserVisible ? '隐藏网页' : '显示网页'}
                  </button>
                  <button type="button" className="btn" onClick={() => void handleBrowserCapture()} disabled={busyNow}>
                    抓帧
                  </button>
                  <button type="button" className="btn" onClick={() => void handleProbe()} disabled={busyNow}>
                    环境自检
                  </button>
                </div>

                <div className="au-hint-bar">
                  <span>持久化会话已启用（重启保留登录态）；「显示网页」可直接交互登录，「抓帧」后可框选模板或点击透传。</span>
                  <div className="au-canvas-modes">
                    <button
                      type="button"
                      className={`au-chip-btn${canvasMode === 'crop' ? ' is-active' : ''}`}
                      onClick={() => setCanvasMode('crop')}
                    >
                      框选存模板
                    </button>
                    <button
                      type="button"
                      className={`au-chip-btn${canvasMode === 'click' ? ' is-active' : ''}`}
                      onClick={() => setCanvasMode('click')}
                    >
                      点击透传
                    </button>
                  </div>
                </div>

                <div
                  ref={previewRef}
                  className="au-preview au-preview-tall"
                  onMouseDown={handleCanvasMouseDown}
                  onMouseMove={handleCanvasMouseMove}
                  onMouseUp={handleCanvasMouseUp}
                  onMouseLeave={handleCanvasMouseUp}
                  onContextMenu={(e) => {
                    if (canvasMode === 'click' && capture) e.preventDefault()
                  }}
                >
                  {browserVisible ? (
                    <div className="au-preview-empty">内置浏览器实时显示中（点「抓帧」切回静态画面以框选或透传）</div>
                  ) : capture ? (
                    <div className="au-capture-stage">
                      <img ref={imgRef} src={capture.dataUrl} alt="抓帧预览" className="au-capture-img" draggable={false} />
                      {canvasMode === 'crop' && cropRect && cropRect.w > 2 && cropRect.h > 2 ? (
                        <div
                          className="au-crop-box"
                          style={{ left: cropRect.x, top: cropRect.y, width: cropRect.w, height: cropRect.h }}
                        />
                      ) : null}
                    </div>
                  ) : (
                    <div className="au-preview-empty">还没有画面 —— 点「跳转」或「显示网页」打开内置浏览器，再点「抓帧」</div>
                  )}
                </div>

                <div className="au-row au-row-2">
                  <span className="au-row-label">采集模板</span>
                  <input
                    className="input au-material"
                    value={templateName}
                    onChange={(event) => setTemplateName(event.target.value)}
                    placeholder="输入模板名称（不含扩展名）"
                    spellCheck={false}
                  />
                  <button type="button" className="btn" onClick={() => void handleSaveTemplate()} disabled={busyNow || !capture}>
                    保存框选模板
                  </button>
                </div>

                {/* 键鼠模拟控制台 */}
                <div className="au-sim-panel">
                  <div className="au-sim-title">键鼠模拟控制台（{liveInput ? '真跑：直发内置浏览器' : '演练：仅记录日志'}）</div>
                  <div className="au-row au-sim-row">
                    <label className="au-inline-label">X</label>
                    <input className="input au-num" type="number" value={simX} onChange={(e) => setSimX(e.target.value)} />
                    <label className="au-inline-label">Y</label>
                    <input className="input au-num" type="number" value={simY} onChange={(e) => setSimY(e.target.value)} />
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'click', x: parsedX, y: parsedY })} disabled={busyNow}>
                      左键
                    </button>
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'dblclick', x: parsedX, y: parsedY })} disabled={busyNow}>
                      双击
                    </button>
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'rightClick', x: parsedX, y: parsedY })} disabled={busyNow}>
                      右键
                    </button>
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'wheel', x: parsedX, y: parsedY, deltaY: -240 })} disabled={busyNow}>
                      上滚
                    </button>
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'wheel', x: parsedX, y: parsedY, deltaY: 240 })} disabled={busyNow}>
                      下滚
                    </button>
                    <button type="button" className="btn" onClick={() => handleAddMacro({ kind: 'click', x: parsedX, y: parsedY })}>
                      + 加入点击
                    </button>
                  </div>
                  <div className="au-row au-sim-row">
                    <input
                      className="input au-sim-grow"
                      value={simText}
                      onChange={(e) => setSimText(e.target.value)}
                      placeholder="输入要键入的文本（支持中文 / IME）"
                    />
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'typeText', text: simText })} disabled={busyNow || !simText}>
                      输入文本
                    </button>
                    <button type="button" className="btn" onClick={() => handleAddMacro({ kind: 'typeText', text: simText })} disabled={!simText}>
                      + 加入文本
                    </button>
                  </div>
                  <div className="au-row au-sim-row">
                    <input
                      className="input au-key-input"
                      value={simKeys}
                      onChange={(e) => setSimKeys(e.target.value)}
                      placeholder="组合键如 ctrl+a"
                    />
                    <button type="button" className="btn" onClick={() => void runInputAction({ kind: 'key', keys: simKeys })} disabled={busyNow}>
                      发送按键
                    </button>
                    {QUICK_KEYS.map((combo) => (
                      <button
                        key={combo}
                        type="button"
                        className="au-chip-btn"
                        onClick={() => void runInputAction({ kind: 'key', keys: combo })}
                        disabled={busyNow}
                      >
                        {combo}
                      </button>
                    ))}
                    <label className="au-inline-label">等待(ms)</label>
                    <input className="input au-num" type="number" min={0} value={simWaitMs} onChange={(e) => setSimWaitMs(e.target.value)} />
                    <button type="button" className="btn" onClick={() => handleAddMacro({ kind: 'wait', waitMs: parsedWait })}>
                      + 等待
                    </button>
                  </div>

                  {macros.length > 0 ? (
                    <div className="au-macro-box">
                      <div className="au-macro-head">
                        <span>动作序列（{macros.length} 步）</span>
                        <div className="au-macro-actions">
                          <button type="button" className="btn btn-primary" onClick={() => void handleRunMacro()} disabled={busyNow}>
                            执行序列
                          </button>
                          <button type="button" className="btn" onClick={() => setMacros([])} disabled={busyNow}>
                            清空
                          </button>
                        </div>
                      </div>
                      <div className="au-macro-list">
                        {macros.map((step, index) => (
                          <div className="au-macro-item" key={step.id}>
                            <span className="au-macro-idx">{index + 1}</span>
                            <span className="au-macro-label">{step.label}</span>
                            <button type="button" className="au-chip-btn" onClick={() => void runInputAction(step.payload)} disabled={busyNow}>
                              单步
                            </button>
                            <button
                              type="button"
                              className="au-chip-btn"
                              onClick={() => setMacros((prev) => prev.filter((item) => item.id !== step.id))}
                              disabled={busyNow}
                            >
                              删
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <div className="au-row au-row-1">
                  <input
                    className="input au-source"
                    value={sourcePath}
                    onChange={(event) => setSourcePath(event.target.value)}
                    placeholder="选择要拆镜的视频文件完整路径"
                    spellCheck={false}
                  />
                  <button type="button" className="btn au-btn-browse" onClick={() => void handlePickVideo()} disabled={busyNow}>
                    选择视频…
                  </button>
                  <button type="button" className="btn btn-primary au-btn-vision" onClick={() => void handleVision()} disabled={busyNow}>
                    开始拆镜
                  </button>
                  <label className="au-shot-label" htmlFor="au-shot-sec">拆镜间隔(秒)</label>
                  <input
                    id="au-shot-sec"
                    className="input au-shot-sec"
                    type="number"
                    min={1}
                    value={shotSec}
                    onChange={(event) => setShotSec(event.target.value)}
                  />
                  <label className="au-live-toggle" title="外部窗口全黑时勾选改用屏幕抓取（预留开关）">
                    <input type="checkbox" checked={screenGrab} onChange={(e) => setScreenGrab(e.target.checked)} />
                    <span>屏幕抓取</span>
                  </label>
                  <button type="button" className="btn au-btn-probe" onClick={() => void handleProbe()} disabled={busyNow}>
                    环境自检
                  </button>
                </div>

                <div className="au-preview">
                  {vision && vision.shots.length > 0 ? (
                    <div className="au-shots">
                      <div className="au-shots-head">
                        <span>序号</span><span>起 (s)</span><span>止 (s)</span><span>镜头</span>
                      </div>
                      {vision.shots.map((shot) => (
                        <div className="au-shot-row" key={shot.index}>
                          <span>{shot.index}</span>
                          <span>{shot.startSec}</span>
                          <span>{shot.endSec}</span>
                          <span>{shot.label}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="au-preview-empty">还没有拆镜结果 —— 选择视频并点「开始拆镜」</div>
                  )}
                </div>
              </>
            )}

            <p className={`au-probe ${probe && !probe.ok ? 'au-probe-err' : 'au-probe-ok'}`}>
              {probe
                ? `${probe.ok ? '环境自检通过：' : '环境自检未通过：'}${probe.message}${probe.error ? `（${probe.error}）` : ''}`
                : templateStatus || '默认模板将保存至 userData/auto_vision/bili/。'}
            </p>
          </div>
  )
}
