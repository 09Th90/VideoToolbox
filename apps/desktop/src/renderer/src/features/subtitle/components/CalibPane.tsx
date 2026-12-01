import { Btn, Combo, LogView, Progress, Switch } from '../../../ui/primitives'
import type { SubtitleWorkspace } from '../hooks/useSubtitleWorkspace'

/**
 * 第四段：字幕校准。
 *
 * 此处只保留运行级开关；每块条数 / 字符预算 / 风格 / 思考 / 联网 / 强度已迁
 * 设置 →「AI 校准（Python）」六字段。calib 卡不提供测试按钮，写回只走 settings:patch。
 */
export function CalibPane({ workspace }: { workspace: SubtitleWorkspace }) {
  const modes = workspace.modes.map((mode) => ({ value: mode.key, label: mode.label }))
  const progressValue = workspace.busy.calib
    ? 70
    : workspace.calibStage.includes('完成') || workspace.calibStage.includes('就绪')
      ? 100
      : 0

  return (
    <>
      <p className="tab-caption">
        术语级按 BILINGUAL_TERMS 等词表校准；成品写回保持序号 / 时间轴 / 空行 / 换行 / BOM 原样。
        AI 六项参数（每块条数 / 字符预算 / 风格 / 思考 / 联网 / 强度）在「设置 → AI 校准」。
      </p>

      <div className="field-row">
        <span className="field-label">输入字幕</span>
        <div className="ctl">
          <input
            className="input grow"
            readOnly
            value={workspace.calibSrc}
            placeholder="选择一个 .srt 文件"
          />
          <Btn icon="folder" onClick={() => void workspace.calibPickIn()}>浏览…</Btn>
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">输出位置</span>
        <div className="ctl">
          <input
            className="input grow"
            readOnly
            value={workspace.calibOut}
            placeholder="留空 = 同目录 .calib.srt"
          />
          <Btn icon="save" onClick={() => void workspace.calibPickOut()}>另存为…</Btn>
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">片源模式</span>
        <div className="ctl">
          <Combo value={workspace.calibMode} options={modes} onChange={workspace.setCalibMode} />
        </div>
      </div>

      <div className="hrow">
        <span className="grow">同时修正英文/参考行术语（仅双语模式；默认不动）</span>
        <Switch checked={workspace.calibFixEn} onChange={workspace.setCalibFixEn} />
      </div>

      <div className="hrow">
        <span className="grow">生成中文对照报告（.md）</span>
        <Switch checked={workspace.calibReport} onChange={workspace.setCalibReport} />
      </div>

      <div className="hrow">
        <span className="grow">仅统计（不写文件，只列出命中）</span>
        <Switch checked={workspace.calibStatsOnly} onChange={workspace.setCalibStatsOnly} />
      </div>

      <div className="hrow">
        <span className="grow">AI 校准（术语基线 + 逐块复校，需在设置页填 AI 密钥）</span>
        <Switch checked={workspace.calibAi} onChange={workspace.setCalibAi} />
      </div>

      {workspace.calibAi ? (
        <div className="field-note" id="calibAiNote">
          若开启 AI 校准，此处即基线产物：Final 将在其基础上继续复校（不改中文行以外字节）
        </div>
      ) : null}

      <div className="field-note">
        AI 校准的六项参数只由「设置 → AI 校准（Python）」持有；本卡没有测试按钮，也没有 config.save 写回。
      </div>

      <div className="hrow">
        <Progress value={progressValue} className="grow" />
        <span className="dim nowrap" style={{ fontSize: 12 }} id="calibStage">
          {workspace.calibStage}
        </span>
        <Btn
          primary
          icon="play"
          disabled={workspace.busy.calib}
          onClick={() => void workspace.runCalib(workspace.calibAi ? 1 : 0)}
        >
          开始校准
        </Btn>
        <Btn
          icon="sync"
          disabled={workspace.busy.calib || !workspace.hasCalibOutput}
          onClick={() => void workspace.calibAgain()}
        >
          再次校准
        </Btn>
        <Btn icon="redo" onClick={workspace.refreshCalib}>刷新</Btn>
      </div>

      <h3>校准日志</h3>
      <div id="calibProgress" className="progress hidden"><div className="chunk" /></div>
      <LogView entries={workspace.logs.calib} height={190} />
    </>
  )
}
