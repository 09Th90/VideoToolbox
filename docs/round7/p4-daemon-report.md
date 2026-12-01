# P4 · Python 播放器 daemon 实现报告（Round7 / I5 Phase 3）

- 日期：2026-11-28
- 范围：`src/features/_player_daemon.py`（新增）+ `tests/test_player_daemon.py`（新增）；Python 工程引擎/冻结文件零改动
- 契约：docs/round6/editor-adr.md §10（播放器冻结协议：§10.3 daemon ops/事件/参数、§10.5 通道平面）+ docs/round6/player-spike-report.md（产品化基础）
- 原型：`data/tmp/spike/spike_s1_player.py`（397 行 spike 全量照搬位：argtypes / make_child_window / move_child_window / message_pump / _window_thread / UTF-8 reconfigure / emit_safe / mpv_lock / stdin 主循环 / 收口）
- 通道归属：daemon 不进 agent_cli 注册表（P1 独占注册面），由 TS 直接 `python src/features/_player_daemon.py --parent-hwnd <N> --mpv-dir <dir>` 拉起；它是唯一偏离「一次一进程」信封的常驻模块（ADR §10.3）

## 1. 交付清单

| 文件 | 行数 | 说明 |
| --- | --- | --- |
| `src/features/_player_daemon.py` | 622 | 常驻 libmpv 宿主：ctypes 跨进程 WS_CHILD 子窗口（同线程消息泵）+ MPV(wid=child) + stdin JSON 行协议；复用 `features/_mpv_loader.load_mpv`（P1 副本，不拖 PySide6） |
| `tests/test_player_daemon.py` | 704 | 端到端测试：裸 Win32 探针窗口（无 Electron）+ daemon 子进程 harness + lavfi 本地媒体矩阵 + KB/引擎指纹 + 0 残留收口 |
| `data/tmp/p4_echo_probe.py` | 84 | 验收 3 的父窗口探针（echo 直跑编排用，非生产） |

日志（`docs/round7/logs/`）：`p4-unittest.log`（全绿跑）、`p4-daemon-frames.log`（daemon stdout 帧全量回写，343 帧）、`p4-echo-demo.log`（echo 直跑）、`p4-echo-probe.log`。

## 2. 协议（实现轮起草，字段表以 ADR §10.3/§10.5 为冻结依据）

- 请求（stdin 每行 JSON）：`{"id":N,"op":"load","file":...}` / `play` / `pause{on?}` / `seek{ms,exact?}` / `step{n}` / `speed{rate}` / `close` / `rect{x,y,w,h,dpr}` / `get{name}` / `set{name,value}` / `cmd{args}` / `quit`。
- 响应：`{"event":"resp","req":id,"ok":bool,"op":..,"result":..}`（出错另有 `"err"`；badjson 时 `req:null`）。
- 事件：`ready{child,parent,pid,getParentOk}`（窗口+MPV **均就绪**后发，TS 以此放行首个 load）/ `pos{ms,pause}`（**40ms 节流**，无媒体 ms=-1 哨兵）/ `duration{ms}` / `state{pause}` / `fps{fps}` / `aspect{aspect}` / `bye`；duration/fps/aspect/state 变化才推。
- 兼容 spike 对端别名：键 `cmd`≡`op`、`load` 收 `path`、`speed` 收 `v`（TS 正式实现统一用 op/file/rate）。
- MPV 参数 ADR §10.3 逐字：`wid=str(child)`、`input_default_bindings=False`、`input_vo_keyboard=False`、`hr_seek="yes"`、`keep_open="yes"`、`sub_auto="no"`、`sid="no"`、`log_handler=None`（mpv 日志不进 stdout 事件通道）；构造后容错 `osc=False`（no-Lua 构建 OPTION_NOT_FOUND，MpvPlayer 同款）。
- 控制语义照 MpvPlayer：seek→`command("seek", ms/1000, "absolute+exact")`；step→`frame-step`/`frame-back-step` ×|n|（出错即止）；属性别名 get：`duration_ms`/`position_ms`/`fps`(container_fps 缺省 25)/`video_aspect`(video-params→w/h→osd-dimensions 三级回退)。
- rect：daemon 只做 `SetWindowPos(NOZORDER|NOACTIVATE)`，**CSS×dpr 物理像素由 TS 算好传入**；resp 回带 GetWindowRect 回读供校验。
- 收口：quit / stdin EOF → stop 轮询 → `mpv.terminate()`（Qt 教训）→ `PostMessage(WM_CLOSE)` 由泵线程自毁子窗口 → `PostThreadMessage(WM_QUIT)` 终泵 → `bye` → exit 0；致命错误 stderr NDJSON `{"fatal":...}` + `bye{fatal}` + exit 1。

## 3. 测试数字（13/13 全绿，22.9s；`logs/p4-unittest.log`）

| 验收点 | 结果 |
| --- | --- |
| hr-seek 精度（7 目标 × 2 轮，spike 同款 settle 350ms） | 误差样本 `[1,-1,22,11,0,11,2, 1,-1,22,11,0,11,2]` ms——**均值 6.86ms / 最大 22ms**，两轮完全一致（确定性非抖动，6789→6800 +11ms 与 spike 实测逐点吻合，均为 30fps 帧边界吸附） |
| 逐帧步进（5000ms 起 ×10 前/后） | +10=333ms、-10=333ms，**每帧精确 33.333ms=1/30fps** |
| 倍速（墙钟 2s 采样） | 2.0x 实测 2.0000~2.0170；0.5x 实测 0.5000 |
| 格式矩阵（lavfi 本地造） | mp4[h264+aac] / mkv[h264+aac] / hevc.mkv[libx265+aac] / sub.mkv[h264+aac+内嵌 ASS 轨] 全可播：duration≈10000ms、seek 5000 误差 ≤40ms、fps=30 |
| rect 几何同步 | (40,30,640,360)→(100,60,800,450)：回读 w/h 逐像素一致、位移 (60,30) 精确 |
| pos 节流（ADR 冻结 40ms） | 2.2s 播放 47 帧，**间隔 46~47ms**（初版 31ms 塌缩已修，见 §4-3） |
| ready 帧 | child>0、parent==探针 HWND、getParentOk=true、pid 对齐 |
| 坏输入 | badjson→`resp ok:false err:badjson...`；未知 op→`unknown op`；进程存活 |
| quit 收口 | resp+bye、exit 0；**window closed=True**（frames log 有 IsWindow 证据） |
| stdin EOF 收口 | bye、exit 0（第二条路径） |
| 无效父 HWND | stderr NDJSON fatal + bye{fatal} + exit 1 |
| 引擎零改动 + KB 零写入 | `subtitle_editor_core.py / subtitle_editor_media.py / _media_service.py / agent_cli.py` sha256 前后一致；`subtitle_learned_kb.json` **sha256=3b405c4e…4680c size=2224530 mtime_ns=1795839878258491000 与 spike 报告基准完全一致** |
| 进程收口 | 全部 daemon 子进程（含 EOF/fatal 例）Popen.wait 确认退出；外部扫描 `_player_daemon/p4_echo_probe` 进程 = 0；atexit 强杀兜底 |

## 4. 产品化相对 spike 的修正（照实）

1. **跨线程 DestroyWindow 修正**：spike 在主线程直接 `DestroyWindow(child)`——该调用对异线程窗口返回 FALSE（ACCESS_DENIED），spike 实际靠进程退出清窗。daemon 改为 `PostMessage(WM_CLOSE)` 让泵线程经 DefWindowProc 自毁，再 `PostThreadMessage(WM_QUIT)` 终泵；frames log 落 `window closed=True`。
2. **事件节流收紧到冻结值**：spike 100ms 无条件推 → ADR 40ms 节流。初版 `Event.wait(0.04)` 被 Windows 定时器粒度截断塌缩到 ~31ms；终版逐拍门控（每拍从实际时刻重排 40ms），实测 46~47ms 稳定。
3. **事件变「变化才推」**：spike 每 100ms 无条件推 pos → daemon pos（ms 或 pause 变化）、duration/fps/aspect/state 变化才推；无媒体 pos ms=-1。chatty 度低于 Qt 轮询（MpvPlayer 的 playing_changed 是每 40ms 无条件发）。
4. **load 语义 MpvPlayer 化**：spike loadfile 后自动播 → daemon `pause=True → loadfile`（MpvPlayer.load 默认不自动播），播放由 TS 显式 `play`。
5. **load/close 代际清零帧**：同文件重载时 duration/fps/aspect 数值不变、事件不会重发（首轮测试实证超时），daemon 给 load/close 加代际计数，poller 见代际变化先推一组 `duration 0 / fps 0 / aspect 0` 再推真实值——TS 有确定性的「换源清屏」帧序。ADR 未规定，属协议补充（见 §5）。
6. **ready 时点后移**：spike ready 在 MPV 构造前 → daemon 窗口+MPV 均就绪后发（TS 拿 ready 即可首个 load，不会撞未初始化实例）。
7. **事件集去 spike 化**：删 spike 的 `loaded`（任务冻结事件表无此帧；load 的 resp 即确认）与独立 `fatal` 帧（并入 `bye{fatal}`）。

## 5. 与 ADR/spike 的偏差声明（TS 对接前必读）

| # | 偏差 | 性质 |
| --- | --- | --- |
| D-1 | load 默认停帧（不自动播） | MpvPlayer 语义对齐；ADR 未冻结 load 自动性 |
| D-2 | 新增 duration/fps/aspect 清零帧（load/close 后） | ADR 未规定的协议补充，向后兼容（TS 不关心可忽略） |
| D-3 | resp 帧带 `op` 字段、rect resp 带 `child_rect`/`dpr` 回读 | 冻结形状之外的调试取证字段 |
| D-4 | spike 兼容别名（cmd/path/v） | 过渡期容忍，TS 正式实现统一 op/file/rate |
| D-5 | state{pause} 在逐帧步进时随 mpv 内部瞬变推送（每步 false→true 各一帧） | mpv 真实状态如实上报；TS 播放按钮若需防抖，建议在 TS 侧合并（daemon 保持诚实帧流） |
| D-6 | `close` op 即 MpvPlayer.close_media（stop），非销毁 daemon | 销毁走 quit/EOF；两段式与 TS 生命周期（页挂载 spawn / 卸载 terminate）对应 |

## 6. 已知边界（承 spike §7，daemon 范围内新增）

- 单机单 GPU、10s lavfi 样本；长视频/网络流/4K 未测。HEVC 为软解路径实测（hwdec 默认档）。
- 测试探针窗口可见（裸 Win32 顶层窗 + 消息泵线程）；Electron 场景的 transparent 主窗口、DPI 200% 几何、点击归属、U-07 系统级边界属 P5/TS 集成轮验证项，daemon 侧不做断言。
- 倍速采样含 get 往返抖动（±1% 内）；EOF 保持 keep_open（播放器不退，quit 才退）。

## 7. 交接给 TS（P5 集成）的对接要点

1. spawn：`python src/features/_player_daemon.py --parent-hwnd <topHwnd> --mpv-dir tools/mpv [--width --height]`；stdin/stdout 管道 + 显式 UTF-8；等 `ready` 再发首个 load。
2. rect：`getBoundingClientRect × devicePixelRatio` 四舍五入成物理 px 直接发（daemon 不做换算）；1px 错位会透桌面（spike §2.2-2）。
3. 生命周期：页卸载 `quit`（或 stdin.end）→ 等 `bye` → 进程退出码 0；崩溃重启上限 3 次（ADR §10.3）。
4. 事件接 `pos/duration/state/fps/aspect` 直推 UI；`ms<0` = 无媒体。
5. 通道平面映射：`player:command` invoke → 本协议 op/resp；`player:rect` send → rect op；`player:state` event → pos/duration/state/fps/aspect 事件流。
