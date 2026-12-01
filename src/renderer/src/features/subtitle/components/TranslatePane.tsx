import { Btn, Combo, LogView, Progress, Spin, Switch } from '../../../ui/primitives'
import type { SubtitleWorkspace } from '../hooks/useSubtitleWorkspace'

const SERVICES = [
  { value: 'bing', label: '微软翻译' },
  { value: 'deepl', label: 'DeepL' },
  { value: 'deeplx', label: 'DeepLx' },
  { value: 'google', label: '谷歌翻译' }
]

const TARGETS = ['简体中文', '繁体中文', '英语', '日语', '韩语'].map((label) => ({ value: label, label }))

/**
 * 第三段：字幕翻译。
 *
 * 预览只使用服务返回的 segments 映射后的 cues；失败译文显示“未译出（原文保留）”，
 * 不把 ERROR 字面值带给用户。DeepL Key 仅本次运行，保存偏好时被 api 层剔除。
 */
export function TranslatePane({ workspace }: { workspace: SubtitleWorkspace }) {
  const { tlOptions, setTlOptions } = workspace

  return (
    <>
      <p className="tab-caption">
        输出为双语字幕（原文在上、译文在下）；失败的 cue 只保留原文，不写 ERROR。
        预览由 segments 映射，不再复用引擎里的旧 cues。
      </p>

      <div className="field-row">
        <span className="field-label">字幕文件</span>
        <div className="ctl">
          <input
            className="input grow"
            readOnly
            value={workspace.tlSrc?.path || ''}
            placeholder="选择一个 .srt 文件"
          />
          <Btn icon="folder" onClick={() => void workspace.pickTranslateSource()}>浏览…</Btn>
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">翻译服务</span>
        <div className="ctl">
          <Combo
            value={tlOptions.service}
            options={SERVICES}
            onChange={(service) =>
              setTlOptions({ ...tlOptions, service: service as typeof tlOptions.service })
            }
          />
        </div>
      </div>

      <div className="hrow">
        <span className="grow">翻译字幕</span>
        <Switch checked={tlOptions.enabled} onChange={(enabled) => setTlOptions({ ...tlOptions, enabled })} />
      </div>

      <div className="field-row">
        <span className="field-label">目标语言</span>
        <div className="ctl">
          <Combo
            value={tlOptions.target}
            options={TARGETS}
            onChange={(target) => setTlOptions({ ...tlOptions, target })}
          />
        </div>
      </div>

      <div className="field-row">
        <span className="field-label">线程数</span>
        <div className="ctl">
          <Spin
            value={tlOptions.threads}
            min={1}
            max={16}
            onChange={(threads) => setTlOptions({ ...tlOptions, threads })}
          />
        </div>
      </div>

      {tlOptions.service === 'deeplx' ? (
        <div className="field-row">
          <span className="field-label">DeepLx 端点</span>
          <div className="ctl">
            <input
              className="input"
              value={tlOptions.deeplxEndpoint}
              onChange={(event) => setTlOptions({ ...tlOptions, deeplxEndpoint: event.target.value })}
              placeholder="http://127.0.0.1:1188 或 https://api.deeplx.org"
            />
          </div>
        </div>
      ) : null}

      {tlOptions.service === 'deepl' ? (
        <>
          <div className="field-row">
            <span className="field-label">DeepL Key</span>
            <div className="ctl">
              <input
                className="input"
                type="password"
                value={tlOptions.deeplKey}
                onChange={(event) => setTlOptions({ ...tlOptions, deeplKey: event.target.value })}
                placeholder="DeepL API Key"
              />
              <span className="field-note">仅本次运行，不保存；保存偏好不会携带此 Key。</span>
            </div>
          </div>
          <div className="hrow">
            <span className="grow">使用 DeepL Pro（api.deepl.com）</span>
            <Switch checked={tlOptions.deeplPro} onChange={(deeplPro) => setTlOptions({ ...tlOptions, deeplPro })} />
          </div>
        </>
      ) : null}

      <div className="hrow">
        <Progress value={workspace.tlProgress.pct} className="grow" />
        <span className="dim nowrap" style={{ fontSize: 12 }} id="tlStage">
          {workspace.tlProgress.label}
        </span>
        <Btn
          primary
          icon="play"
          disabled={workspace.busy.translate}
          onClick={() => void workspace.runTranslate()}
        >
          开始翻译
        </Btn>
      </div>

      <h3>翻译预览 <span className="field-note">（双语文件预览；失败 cue 不显示 ERROR）</span></h3>
      <div className="table-wrap">
        <table className="grid">
          <colgroup><col style={{ width: 50 }} /><col style={{ width: 110 }} /><col /><col /></colgroup>
          <thead>
            <tr><th>#</th><th>时间</th><th>原文</th><th>译文</th></tr>
          </thead>
          <tbody id="tlBody">
            {workspace.tlCues.length === 0 ? (
              <tr><td colSpan={4} className="dim">尚无结果</td></tr>
            ) : (
              workspace.tlCues.map((cue) => (
                <tr key={cue.no}>
                  <td>{cue.no}</td>
                  <td title={`${cue.start} --> ${cue.end}`}>{cue.start}</td>
                  <td title={cue.text}>{cue.text}</td>
                  <td title={cue.translated}>
                    {cue.translated || <span className="dim">未译出（原文保留）</span>}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <h3>翻译日志</h3>
      <LogView entries={workspace.logs.translate} height={150} />
    </>
  )
}
