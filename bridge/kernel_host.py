"""常驻原版 Hermes-Agent 内核桥接进程（自写宿主组件，不改 vendor 内任何原文件）。

协议约定：
- 所有请求/响应/事件 NDJSON 帧只走第 4 条 stdio 管道（fd 3，由 Electron/Node spawn 的 stdio[3] 提供）。
- worker 的 fd 0 置空（stdin='ignore'），stdout/stderr 仅作普通日志输出，绝不会污染协议流。
- API key 只由 Electron 主进程通过 fd 3 的 init 帧在内存传入 AIAgent 构造参数；不写入环境变量、命令行或 config.yaml。
"""
from __future__ import annotations

import argparse
import json
import os
import queue
import sqlite3
import sys
import threading
import time
import traceback
import uuid
from pathlib import Path
from typing import Any, Optional

# 在导入任何 Hermes 模块前禁止写 .pyc，保证 vendor 目录字节纯净
sys.dont_write_bytecode = True
os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
# 让危险审批走确定性的 single_query_mode: deny（ContextVar finite_turn 不受影响，background_review 仍可运行）
os.environ.setdefault('HERMES_SINGLE_QUERY_SESSION', '1')

BRIDGE_DIR = Path(__file__).resolve().parent
if str(BRIDGE_DIR) not in sys.path:
    sys.path.insert(0, str(BRIDGE_DIR))

from bridge_protocol import FdFrameWriter, Redactor, iter_frames  # noqa: E402
import cluster_runtime  # noqa: E402
import config_render  # noqa: E402
import preset_seed  # noqa: E402


def _redact_env(env: dict[str, str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for k, v in env.items():
        if any(tag in k.upper() for tag in ('KEY', 'TOKEN', 'SECRET')) and isinstance(v, str) and len(v) > 8:
            out[k] = '***'
        else:
            out[k] = v
    return out


class KernelBridge:
    def __init__(self, vendor_dir: str, hermes_home: str, preset_dir: str, root_dir: str, read_fd: int = 3, write_fd: int = 4) -> None:
        self.vendor_dir = Path(vendor_dir).resolve()
        self.hermes_home = Path(hermes_home).resolve()
        self.preset_dir = Path(preset_dir).resolve()
        self.root_dir = Path(root_dir).resolve()
        self.redactor = Redactor()
        self.read_fd = read_fd
        self.writer = FdFrameWriter(write_fd, self.redactor)
        self.cmd_queue: queue.Queue[dict[str, Any]] = queue.Queue()

        self._state_lock = threading.Lock()
        self._init_lock = threading.Lock()
        self._job_mutex = threading.Lock()
        self.initialized = False
        self.initializing = False
        self.last_init_error: Optional[str] = None
        self.init_info: dict[str, Any] = {}
        self.init_cfg: dict[str, Any] = {}
        self.active_job: Optional[dict[str, Any]] = None
        self.shutdown_requested = threading.Event()

    # ---------------- 基础工具 ----------------

    def log_stderr(self, text: str) -> None:
        clean = self.redactor.scrub_text(str(text))
        try:
            sys.stderr.write(f'[kernel-bridge] {clean}\n')
            sys.stderr.flush()
        except Exception:
            pass

    def emit_event(self, job_id: str, kind: str, data: dict[str, Any]) -> None:
        self.writer.send({'type': 'event', 'jobId': job_id, 'event': {'type': kind, **data}})

    def reply(self, req_id: Any, ok: bool, **extra: Any) -> None:
        frame: dict[str, Any] = {'type': 'reply', 'id': req_id, 'ok': ok}
        frame.update(extra)
        self.writer.send(frame)

    def _setup_vendor_path(self) -> None:
        if not self.vendor_dir.is_dir():
            raise RuntimeError(f'缺少原版 Hermes 内核目录：{self.vendor_dir}')
        # 移除指向其它 hermes-src 的 PEP 660 editable finder，强制使用 vendor 快照
        kept_meta = []
        for f in sys.meta_path:
            mod = getattr(type(f), '__module__', '') or ''
            if '__editable__' in mod or '__editable__' in str(type(f)):
                continue
            kept_meta.append(f)
        sys.meta_path[:] = kept_meta
        sys.path[:] = [
            p for p in sys.path
            if p and 'hermes-src' not in str(p).replace('\\', '/')
        ]
        vp = str(self.vendor_dir)
        if vp in sys.path:
            sys.path.remove(vp)
        sys.path.insert(0, vp)
        sys.path.insert(1, str(BRIDGE_DIR))

    @staticmethod
    def _cluster_plan(cfg: dict[str, Any]) -> tuple[bool, list[str], str]:
        return config_render.cluster_plan(cfg)

    def _render_config(self, cfg: dict[str, Any]) -> Path:
        return config_render.render_config(
            cfg,
            root_dir=self.root_dir,
            preset_dir=self.preset_dir,
            hermes_home=self.hermes_home,
        )

    def _active_job_file(self) -> Path:
        return self.hermes_home / 'active_job.json'

    def _write_active_job(self, params: dict[str, Any], merged: dict[str, Any]) -> None:
        """把宿主确定的 mode / 路径写入作业上下文，供 MCP calib_session_open 强制采用。"""
        mode = str(params.get('mode') or '').strip()
        if not mode:
            return
        data = {
            'jobId': str(params.get('jobId') or ''),
            'mode': mode,
            'sourcePath': str(params.get('sourcePath') or ''),
            'workDir': str(params.get('workDir') or ''),
            'outPath': str(params.get('outPath') or ''),
            'fixEn': bool((merged.get('calib') or {}).get('fixEn')),
            'startedAt': time.time(),
        }
        target = self._active_job_file()
        tmp = target.with_name(target.name + '.tmp')
        try:
            tmp.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')
            os.replace(tmp, target)
        except Exception as e:
            self.log_stderr(f'write active_job.json failed: {e}')

    def _clear_active_job(self) -> None:
        try:
            self._active_job_file().unlink(missing_ok=True)
        except Exception:
            pass

    def _seed_persistent_home(self, force_preset: bool = False) -> bool:
        return preset_seed.seed_persistent_home(
            self.hermes_home,
            self.preset_dir,
            force_preset=force_preset,
        )

    def _origin_check(self, mod: Any) -> str:
        p = Path(mod.__file__).resolve()
        if not p.is_relative_to(self.vendor_dir):
            raise RuntimeError(f'模块 {mod.__name__} 未从内置 vendor 加载，而是来自：{p}')
        return str(p)

    def do_init(self, params: dict[str, Any]) -> dict[str, Any]:
        with self._init_lock:
            self.initializing = True
            self.last_init_error = None
            try:
                t_init = time.time()
                self.log_stderr(f'[init-timeline] 0.0s setup vendor path...')
                self._setup_vendor_path()
                self.log_stderr(f'[init-timeline] {time.time() - t_init:.1f}s vendor path ready')
                try:
                    cluster_runtime.install_resolver()
                except Exception as e:
                    self.log_stderr(f'[init-timeline] cluster runtime resolver install failed: {e}')
                ai = params.get('ai') or {}
                key = str(ai.get('key') or '').strip()
                self.redactor.add_secret(key)
                if not ai.get('textModel') or not ai.get('baseUrl'):
                    raise RuntimeError('AI 接口地址或文本模型未配置')
                if not key:
                    raise RuntimeError('API Key 未配置')

                mcp = params.get('mcp') or {}
                server_py = Path(mcp.get('serverPath') or str(self.root_dir / 'tools' / 'python' / 'calib_mcp_server.py'))
                if not server_py.is_file():
                    raise RuntimeError(f'缺少校准工具面脚本：{server_py}')
                python_exe = Path(mcp.get('pythonExe') or str(self.root_dir / '.runtime' / 'hermes-venv' / 'Scripts' / 'python.exe'))
                if not python_exe.is_file():
                    raise RuntimeError(f'缺少校准工具面 Python 解释器：{python_exe}')
                engine_dir = Path(mcp.get('engineDir') or str(self.root_dir / 'tools' / 'engine'))
                if not engine_dir.is_dir():
                    raise RuntimeError(f'缺少校准权威引擎目录：{engine_dir}')

                os.environ['HERMES_HOME'] = str(self.hermes_home)
                # 双库根：kb/calib/<scope>/calib.sqlite（校准库）+ kb/wiki/<scope>/（知识库，Markdown + 索引）
                os.environ['VT_KB_ROOT'] = str(self.root_dir / 'kb')
                os.environ['VT_CALIB_KB_PATH'] = str(self.root_dir / 'subtitle_learned_kb.json')
                os.environ['VT_CALIB_KB'] = str(self.root_dir / 'subtitle_learned_kb.json')
                os.environ.pop('VT_CALIB_KB_DB', None)
                first_seed = self._seed_persistent_home(force_preset=bool(params.get('forcePreset')))
                self._render_config(params)

                self.log_stderr(f'[init-timeline] {time.time() - t_init:.1f}s config rendered & home seeded, importing run_agent...')
                import run_agent
                import agent.conversation_loop
                import tools.calls
                import agent.background_review
                import agent.curator
                self.log_stderr(f'[init-timeline] {time.time() - t_init:.1f}s core modules imported, discovering MCP...')
                for m in (run_agent, agent.conversation_loop, tools.calls, agent.background_review, agent.curator):
                    self._origin_check(m)

                from hermes_cli import config as hc_config
                with hc_config._LOAD_CONFIG_CACHE_lock if hasattr(hc_config, '_LOAD_CONFIG_CACHE_lock') else _NullCtx():
                    try:
                        hc_config._LOAD_CONFIG_CACHE.clear()
                        hc_config._RAW_CONFIG_CACHE.clear()
                    except Exception:
                        pass

                from tools.mcp.manager import discover_mcp_tools
                from tools.registry import registry

                self.log_stderr(f'[init-timeline] {time.time() - t_init:.1f}s before discover_mcp_tools...')
                discovered = discover_mcp_tools(allowed_mcp_names=['vt_calib'])
                self.log_stderr(f'[init-timeline] {time.time() - t_init:.1f}s discover_mcp_tools returned {len(discovered or [])} tools: {str((discovered or [])[:5])[:200]}')
                all_names = registry.get_all_tool_names()
                vt_names = [n for n in all_names if n.startswith('mcp__vt_calib') or n in (discovered or [])]
                self.log_stderr(f'[init-timeline] {time.time() - t_init:.1f}s registry total={len(all_names)} vt_names={len(vt_names)}')
                if not any(n.endswith('calib_session_open') for n in vt_names):
                    raise RuntimeError(f'校准 MCP 工具面未注册成功（未发现 calib_session_open；discovered={len(discovered or [])}, vt_names={vt_names[:8]}）')

                bg_enabled_cfg = bool((params.get('hermes') or {}).get('backgroundReview', True))
                bg_effective = False
                self.log_stderr('checkpoint: before load_background_review_settings')
                try:
                    from agent.background_review import load_background_review_settings
                    bg_effective = bool(load_background_review_settings()[0])
                except Exception as e:
                    self.log_stderr(f'load_background_review_settings 检查失败：{e}')
                self.log_stderr(f'checkpoint: bg_effective={bg_effective}, counting skills/memory')

                # 统计持久记忆条目与技能数量
                mem_info = self._memory_and_skill_stats()
                self.log_stderr('checkpoint: mem_info counted, sending reply')

                self.init_cfg = params
                self.initialized = True
                self.init_info = {
                    'kernel': 'builtin-hermes-agent',
                    'vendorDir': str(self.vendor_dir),
                    'hermesHome': str(self.hermes_home),
                    'soulPath': str(self.hermes_home / 'SOUL.md'),
                    'firstSeed': first_seed,
                    'model': ai.get('textModel'),
                    'vtCalibTools': len(vt_names),
                    'vtCalibToolNames': sorted(vt_names)[:40],
                    'totalRegistryTools': len(all_names),
                    'backgroundReviewConfigured': bg_enabled_cfg,
                    'backgroundReviewEffective': bg_effective,
                    **mem_info,
                }
                return self.init_info
            except Exception as e:
                self.initialized = False
                self.last_init_error = self.redactor.scrub_text(f'{e}')
                self.log_stderr('init failed:\n' + self.redactor.scrub_text(traceback.format_exc()))
                raise
            finally:
                self.initializing = False

    def _kb_library_root(self) -> Path:
        return self.root_dir / 'kb'

    def _wiki_stats(self) -> dict[str, int]:
        """知识库统计：Markdown 页数 / 正文总字数 / 项目笔记（project/hermes-calib）字数。"""
        wiki_root = self._kb_library_root() / 'wiki'
        pages = 0
        total_chars = 0
        project_chars = 0
        if wiki_root.is_dir():
            for md in wiki_root.rglob('*.md'):
                try:
                    text = md.read_text(encoding='utf-8', errors='replace').lstrip('\ufeff')
                except OSError:
                    continue
                body = text
                if text.startswith('---'):
                    lines = text.splitlines()
                    for i in range(1, len(lines)):
                        if lines[i].strip() == '---':
                            body = '\n'.join(lines[i + 1:]).strip()
                            break
                pages += 1
                total_chars += len(body)
                rel = md.relative_to(wiki_root).parts
                if len(rel) >= 3 and rel[0] == 'project' and rel[1] == 'hermes-calib':
                    project_chars += len(body)
        return {'wikiPages': pages, 'wikiChars': total_chars, 'projectNotesChars': project_chars}

    def _kb_candidate_stats(self) -> tuple[int, int]:
        """校准库词条统计：聚合 kb/calib/**/calib.sqlite；无 scope 库时回退旧 storage.candidatesDb / JSON candidates。"""
        kb_dir = self._kb_library_root() / 'calib'
        total = 0
        confirmed = 0
        found_db = False
        dbs = sorted(p for p in kb_dir.glob('*/calib.sqlite') if p.is_file()) if kb_dir.is_dir() else []
        for db_path in dbs:
            found_db = True
            try:
                conn = sqlite3.connect(db_path.resolve().as_uri() + '?mode=ro', uri=True, timeout=2.0)
                try:
                    conn.execute('PRAGMA query_only=ON')
                    total += int(conn.execute('SELECT COUNT(*) FROM candidates').fetchone()[0])
                    confirmed += int(conn.execute("SELECT COUNT(*) FROM candidates WHERE status='confirmed'").fetchone()[0])
                finally:
                    conn.close()
            except Exception:
                pass
        if found_db:
            return total, confirmed
        kb_path = self.root_dir / 'subtitle_learned_kb.json'
        data: Any = None
        try:
            if kb_path.is_file():
                data = json.loads(kb_path.read_text(encoding='utf-8'))
        except Exception:
            data = None
        storage = data.get('storage') if isinstance(data, dict) else None
        db_path = self.root_dir / 'data' / 'calib_kb.sqlite'
        if isinstance(storage, dict) and storage.get('candidatesBackend') == 'sqlite' and storage.get('candidatesDb'):
            db_path = self.root_dir / str(storage['candidatesDb'])
        if db_path.is_file():
            try:
                conn = sqlite3.connect(db_path.resolve().as_uri() + '?mode=ro', uri=True, timeout=2.0)
                try:
                    conn.execute('PRAGMA query_only=ON')
                    total = int(conn.execute('SELECT COUNT(*) FROM candidates').fetchone()[0])
                    confirmed = int(conn.execute("SELECT COUNT(*) FROM candidates WHERE status='confirmed'").fetchone()[0])
                    return total, confirmed
                finally:
                    conn.close()
            except Exception:
                pass
        if isinstance(data, dict):
            cands = data.get('candidates')
            if isinstance(cands, dict):
                return len(cands), sum(1 for v in cands.values() if isinstance(v, dict) and v.get('status') == 'confirmed')
        return 0, 0

    def _memory_and_skill_stats(self) -> dict[str, Any]:
        """统计校准库词条规模、知识库页数/字数与 HERMES_HOME 技能文件数。"""
        kb_candidates = 0
        kb_confirmed = 0
        wiki = {'wikiPages': 0, 'wikiChars': 0, 'projectNotesChars': 0}
        try:
            kb_candidates, kb_confirmed = self._kb_candidate_stats()
            wiki = self._wiki_stats()
        except Exception:
            pass
        skill_count = 0
        skills_root = self.hermes_home / 'skills'
        if skills_root.is_dir():
            for p in skills_root.rglob('SKILL.md'):
                if p.is_file():
                    skill_count += 1
        return {
            'skillFileCount': skill_count,
            'kbCandidates': kb_candidates,
            'kbConfirmed': kb_confirmed,
            'wikiPages': wiki['wikiPages'],
            'wikiChars': wiki['wikiChars'],
            'projectNotesChars': wiki['projectNotesChars'],
        }

    def status_snapshot(self) -> dict[str, Any]:
        busy = self.active_job is not None and self.active_job.get('done') is False
        stats = self._memory_and_skill_stats() if self.hermes_home.is_dir() else {}
        return {
            'initialized': self.initialized,
            'initializing': self.initializing,
            'busy': busy,
            'activeJobId': (self.active_job or {}).get('job_id') if busy else None,
            'lastInitError': self.last_init_error,
            **stats,
        }

    # ---------------- 回调构造 ----------------

    def _make_callbacks(self, job_id: str) -> dict[str, Any]:
        tool_t0: dict[str, float] = {}
        # 当前模型步的思考链增量累积，用于识别流式结束后 Hermes 对整段 reasoning 的重复回调
        reasoning_state: dict[str, str] = {'buf': ''}

        def on_tool_start(*args: Any, **kwargs: Any) -> None:
            try:
                reasoning_state['buf'] = ''
                call_id = str(kwargs.get('call_id') or (args[0] if len(args) > 0 else ''))
                tool_t0[call_id] = time.time()
                name = kwargs.get('tool_name') or kwargs.get('name') or (args[1] if len(args) > 1 else '')
                targs = kwargs.get('args') or (args[2] if len(args) > 2 else None)
                if not isinstance(targs, (dict, list)):
                    targs = str(targs or '')
                self.emit_event(job_id, 'tool_start', {
                    'toolCallId': str(call_id or ''),
                    'name': str(name or ''),
                    'input': targs,
                    'at': int(time.time() * 1000),
                })
            except Exception as e:
                self.log_stderr(f'on_tool_start callback err: {e}')

        def on_tool_complete(*args: Any, **kwargs: Any) -> None:
            try:
                call_id = kwargs.get('call_id') or (args[0] if len(args) > 0 else '')
                name = kwargs.get('tool_name') or kwargs.get('name') or (args[1] if len(args) > 1 else '')
                targs = kwargs.get('args')
                res = kwargs.get('result')
                if len(args) >= 4:
                    targs = args[2]
                    res = args[3]
                elif len(args) == 3 and res is None:
                    res = args[2]
                if isinstance(res, (dict, list)):
                    output = json.dumps(res, ensure_ascii=False)
                    is_err = bool(res.get('isError')) if isinstance(res, dict) else False
                else:
                    output = str(res if res is not None else '')
                    is_err = False
                    s = output.lstrip()
                    if s.startswith('{"') or s.startswith('[{'):
                        try:
                            j = json.loads(s)
                            if isinstance(j, dict):
                                is_err = bool(j.get('isError')) or (isinstance(j.get('structuredContent'), dict) and j['structuredContent'].get('ok') is False and j['structuredContent'].get('isError'))
                        except Exception:
                            pass
                    if not is_err and s.lower().startswith('error:'):
                        is_err = True
                if len(output) > 600_000:
                    output = output[:600_000] + '... [bridge truncated]'
                self.emit_event(job_id, 'tool_complete', {
                    'toolCallId': str(call_id or ''),
                    'name': str(name or ''),
                    'input': targs if isinstance(targs, (dict, list)) else str(targs or ''),
                    'output': output,
                    'is_error': bool(is_err),
                    'durationMs': max(0, int((time.time() - tool_t0.pop(str(call_id or ''), time.time())) * 1000)),
                    'at': int(time.time() * 1000),
                })
            except Exception as e:
                self.log_stderr(f'on_tool_complete callback err: {e}')

        def on_step(*args: Any, **kwargs: Any) -> None:
            try:
                reasoning_state['buf'] = ''
                n = kwargs.get('step') or kwargs.get('iteration') or (args[0] if args else 0)
                self.emit_event(job_id, 'step', {'step': n, 'at': int(time.time() * 1000)})
            except Exception:
                pass

        def on_status(*args: Any, **kwargs: Any) -> None:
            try:
                msg = kwargs.get('message') or (args[-1] if args else '')
                if isinstance(msg, str) and msg.strip():
                    self.emit_event(job_id, 'status', {'text': msg[:400]})
            except Exception:
                pass

        def on_reasoning(*args: Any, **kwargs: Any) -> None:
            try:
                raw = kwargs.get('text')
                if raw is None:
                    raw = kwargs.get('reasoning')
                if raw is None and args:
                    raw = args[0]
                text = raw if isinstance(raw, str) else ('' if raw is None else str(raw))
                if not text:
                    return
                # Hermes 流式返回结束后还会用完整 reasoning 再回调一次；与已收增量完全一致时跳过，避免重复拼接
                if reasoning_state['buf'] and len(text) >= 16 and text == reasoning_state['buf']:
                    return
                reasoning_state['buf'] += text
                # 原样透传每个增量（不裁剪空白、不截断），由主进程拼接为完整思考链
                self.emit_event(job_id, 'reasoning', {
                    'text': text,
                    'chars': len(text),
                    'at': int(time.time() * 1000),
                })
            except Exception as e:
                self.log_stderr(f'on_reasoning callback err: {e}')

        def on_notice(*args: Any, **kwargs: Any) -> None:
            try:
                msg = kwargs.get('message') or kwargs.get('text') or (args[-1] if args else '')
                if isinstance(msg, str) and msg.strip():
                    self.emit_event(job_id, 'status', {'text': msg[:400]})
            except Exception:
                pass

        return {
            'tool_start_callback': on_tool_start,
            'tool_complete_callback': on_tool_complete,
            'step_callback': on_step,
            'status_callback': on_status,
            'notice_callback': on_notice,
            'reasoning_callback': on_reasoning,
        }

    # ---------------- 作业执行 ----------------

    def run_job_async(self, req_id: Any, params: dict[str, Any]) -> None:
        job_id = str(params.get('jobId') or '')
        if not job_id:
            self.reply(req_id, False, error='缺少 jobId')
            return
        if not self.initialized:
            self.reply(req_id, False, error='内置 Hermes 内核尚未初始化完成')
            return
        if not self._job_mutex.acquire(blocking=False):
            self.reply(req_id, False, error='已有校准作业正在运行，请等待其完成或先取消当前作业')
            return

        job_rec = {
            'job_id': job_id,
            'req_id': req_id,
            'done': False,
            'cancel_event': threading.Event(),
            'agent': None,
        }
        self.active_job = job_rec
        t = threading.Thread(target=self._job_thread_main, args=(job_rec, params), daemon=True, name=f'calib-job-{job_id[:8]}')
        t.start()

    def do_cancel(self, params: dict[str, Any]) -> dict[str, Any]:
        job_id = str(params.get('jobId') or '')
        rec = self.active_job
        if not rec or rec.get('done'):
            return {'cancelled': False, 'reason': '当前没有正在运行的校准作业'}
        if job_id and rec.get('job_id') != job_id:
            return {'cancelled': False, 'reason': f'jobId 不匹配（当前作业 {rec.get("job_id")}）'}
        rec['cancel_event'].set()
        agent = rec.get('agent')
        interrupted = False
        if agent is not None:
            try:
                agent.hard_interrupt('用户取消字幕校准')
                interrupted = True
            except Exception as e:
                self.log_stderr(f'hard_interrupt failed: {e}')
        self.emit_event(str(rec.get('job_id')), 'status', {'text': '已发送取消信号（hard_interrupt）'})
        return {'cancelled': True, 'hardInterruptSent': interrupted}

    def _job_thread_main(self, rec: dict[str, Any], params: dict[str, Any]) -> None:
        req_id = rec['req_id']
        job_id = rec['job_id']
        agent = None
        store_handle = None
        cluster_key_active = False
        started = time.time()
        reply_ok = False
        reply_payload: dict[str, Any] = {}
        reply_error = ''
        reply_tb = ''
        try:
            from run_agent import AIAgent

            # 如果 init 后配置有变化（如 key 轮换），用最新参数渲染 config 并清缓存
            if params.get('runtimeConfig'):
                merged = {**self.init_cfg, **params['runtimeConfig']}
                self._render_config(merged)
                from hermes_cli import config as hc_config
                try:
                    hc_config._LOAD_CONFIG_CACHE.clear()
                    hc_config._RAW_CONFIG_CACHE.clear()
                except Exception:
                    pass
            else:
                merged = self.init_cfg

            ai = merged.get('ai') or {}
            calib = merged.get('calib') or {}
            hermes = merged.get('hermes') or {}
            self._write_active_job(params, merged)
            self.redactor.add_secret(ai.get('key'))
            main_model = str(ai.get('textModel') or '').strip()
            main_base_url = str(ai.get('baseUrl') or '').strip()
            main_api_key = str(ai.get('key') or '').strip()
            cluster_enabled, cluster_models, _ = self._cluster_plan(merged)
            use_cluster = bool(cluster_enabled and cluster_models and main_base_url and main_model and main_api_key)
            if use_cluster:
                try:
                    cluster_runtime.install_resolver()
                except Exception as e:
                    raise RuntimeError(f'集群模式密钥解析器初始化失败：{e}') from e
                cache_err = cluster_runtime.activate_cluster_key(main_api_key)
                cluster_key_active = True
                if cache_err:
                    self.log_stderr(f'MoA cache clear skipped: {cache_err}')
                self.emit_event(job_id, 'status', {
                    'text': f'集群模式：MoA 已启用（参考模型 {len(cluster_models)} 个：{"、".join(cluster_models)}；聚合模型：{main_model}）'
                })
            elif cluster_enabled:
                self.emit_event(job_id, 'status', {
                    'text': '集群模式已开启，但没有可用的独立成员模型（需与主模型不同且非空），已降级为单模型运行'
                })

            bg_review = bool(hermes.get('backgroundReview', True))
            enabled_toolsets = ['mcp-vt_calib', 'skills', 'memory', 'session_search', 'todo', 'file']
            if calib.get('webEnabled', True):
                enabled_toolsets.append('web')

            effort = str(calib.get('reasoningEffort') or 'high').strip()
            reasoning_cfg = {'effort': effort} if effort else None

            from persistence_assembly import open_persistence, profile_scope
            store_handle = open_persistence(profile_scope(home=self.hermes_home), eager=True)

            callbacks = self._make_callbacks(job_id)
            agent_label = 'calib-cluster（MoA）' if use_cluster else main_model
            self.emit_event(job_id, 'status', {'text': f'正在启动内置 AIAgent（session={job_id}，模型={agent_label}）'})
            agent = AIAgent(
                base_url=main_base_url,
                api_key=main_api_key,
                provider='moa' if use_cluster else 'custom',
                model='calib-cluster' if use_cluster else main_model,
                enabled_toolsets=enabled_toolsets,
                quiet_mode=True,
                verbose_logging=False,
                ephemeral_system_prompt=None,
                load_soul_identity=True,
                skip_context_files=False,
                skip_memory=False,
                skip_background_review=not bg_review,
                reasoning_config=reasoning_cfg,
                session_id=str(params.get('sessionId') or f"calib-{job_id}-{uuid.uuid4().hex[:8]}"),
                persistence=store_handle,
                platform='cli',
                **callbacks,
            )
            # 标记为非交互单查询审批上下文（approval.context 会读 HERMES_SINGLE_QUERY_SESSION），stdin 无 input 阻塞
            rec['agent'] = agent

            # 先触发系统提示构建，核验 SOUL 与 skill 是否真实进入提示
            soul_loaded = False
            skill_preloaded = False
            library_in_prompt = False
            prompt_chars = 0
            try:
                sp = None
                for attr in ('_build_system_prompt', 'build_system_prompt'):
                    fn = getattr(agent, attr, None)
                    if callable(fn):
                        try:
                            sp = fn(None)
                        except TypeError:
                            sp = fn()
                        break
                if sp is None:
                    from agent.system_prompt import build_system_prompt
                    sp = build_system_prompt(agent)
                if isinstance(sp, str):
                    prompt_chars = len(sp)
                    soul_src = (self.hermes_home / 'SOUL.md').read_text(encoding='utf-8', errors='replace')
                    soul_probe = soul_src.strip().splitlines()[0][:40] if soul_src.strip() else ''
                    soul_loaded = bool(soul_probe and soul_probe in sp) or 'VT-CalibAgent' in sp
                    skill_preloaded = 'calib-subtitle' in sp and ('字幕校准（calib-subtitle）' in sp or 'calib_session_open' in sp)
                    # 双库提示：提供者提示块（CALIB LIBRARY MEMORY）与项目页正文首行都进了系统提示
                    project_dir = self._kb_library_root() / 'wiki' / 'project' / 'hermes-calib'
                    first_note_line = ''
                    if project_dir.is_dir():
                        for md in sorted(project_dir.rglob('*.md')):
                            try:
                                raw = md.read_text(encoding='utf-8', errors='replace').lstrip('\ufeff')
                            except OSError:
                                continue
                            body = raw
                            if raw.startswith('---'):
                                lines = raw.splitlines()
                                for i in range(1, len(lines)):
                                    if lines[i].strip() == '---':
                                        body = '\n'.join(lines[i + 1:])
                                        break
                            first_note_line = next((ln.strip() for ln in body.splitlines() if ln.strip()), '')
                            if first_note_line:
                                break
                    probe = first_note_line[:28] if first_note_line else ''
                    if 'CALIB LIBRARY MEMORY' in sp and (not probe or probe in sp):
                        library_in_prompt = True
            except Exception as e:
                self.log_stderr(f'system prompt diagnostic failed: {e}')

            vtn = getattr(agent, 'valid_tool_names', set()) or set()
            mcp_vt_count = sum(1 for n in vtn if str(n).startswith('mcp__vt_calib__'))
            wiki_tools_ready = any(str(n).endswith('__wiki_search') for n in vtn)
            wiki_pages_now = int((self._memory_and_skill_stats() or {}).get('wikiPages') or 0)
            self.emit_event(job_id, 'status', {
                'text': f'内置 AIAgent 就绪：工具 {len(vtn)} 个（含 MCP 校准工具 {mcp_vt_count}/31，知识库工具 wiki_*={"在" if wiki_tools_ready else "缺"}（知识库 {wiki_pages_now} 篇）），SOUL={soul_loaded}，SKILL={skill_preloaded}，max_iterations={getattr(agent, "max_iterations", None)}',
                'toolCount': len(vtn),
                'mcpCalibTools': mcp_vt_count,
                'wikiToolsReady': wiki_tools_ready,
                'wikiPages': wiki_pages_now,
                'soulLoaded': soul_loaded,
                'skillPreloaded': skill_preloaded,
            })

            prompt = str(params.get('prompt') or '')
            res = agent.run_conversation(user_message=prompt, task_id=job_id)

            interrupted = bool(rec['cancel_event'].is_set() or res.get('interrupted'))
            final_response = str(res.get('final_response') or '')

            # 等待原版 background_review 复盘收尾（可被 cancel/shutdown 提前终止等待）
            review_waited_ms = 0
            if bg_review and not interrupted and not res.get('failed') and not self.shutdown_requested.is_set():
                run_handle = None
                try:
                    with getattr(agent, '_background_review_lock', _NullCtx()):
                        run_handle = getattr(agent, '_background_review_run', None)
                except Exception:
                    run_handle = None
                done_ev = getattr(run_handle, 'request_done', None) if run_handle is not None else None
                if done_ev is not None and not done_ev.is_set():
                    self.emit_event(job_id, 'status', {'text': '回合已结束，正在等待后台自改进复盘（memory/skill review）收尾…'})
                    t0 = time.time()
                    max_wait = float(params.get('reviewWaitTimeoutSec') or 120)
                    while not done_ev.is_set() and not rec['cancel_event'].is_set() and not self.shutdown_requested.is_set():
                        if time.time() - t0 >= max_wait:
                            self.emit_event(job_id, 'status', {'text': f'后台复盘超过 {int(max_wait)}s 未完成，保留后台继续运行'})
                            break
                        done_ev.wait(timeout=0.5)
                    review_waited_ms = int((time.time() - t0) * 1000)
                    if done_ev.is_set():
                        self.emit_event(job_id, 'status', {'text': f'后台自改进复盘已完成（{review_waited_ms}ms）'})

            # 空闲时给原版 curator 一次机会（内部自带 interval/idle 门槛，未到期直接返回 None）
            curator_ran = False
            if not interrupted and not self.shutdown_requested.is_set():
                try:
                    from agent.curator import maybe_run_curator
                    summary_box: list[str] = []
                    cres = maybe_run_curator(on_summary=lambda s: summary_box.append(str(s)))
                    if cres:
                        curator_ran = True
                        self.emit_event(job_id, 'status', {'text': 'curator 维护已执行：' + (summary_box[-1][:200] if summary_box else str(cres)[:200])})
                except Exception as e:
                    self.log_stderr(f'curator best-effort skipped: {e}')

            mem_after = self._memory_and_skill_stats()
            tokens_after = self._session_tokens(agent, res)

            reply_obj = {
                'finalResponse': final_response,
                'interrupted': bool(res.get('interrupted') or rec['cancel_event'].is_set()),
                'failed': bool(res.get('failed')),
                'completed': bool(res.get('completed')),
                'error': res.get('error'),
                'turnExitReason': res.get('turn_exit_reason'),
                'apiCalls': res.get('api_calls'),
                'model': res.get('model'),
                'sessionId': res.get('session_id') or agent.session_id,
                'tokens': tokens_after,
                'mainTurnTokens': {
                    'input': res.get('input_tokens') or res.get('prompt_tokens') or 0,
                    'output': res.get('output_tokens') or res.get('completion_tokens') or 0,
                    'cacheRead': res.get('cache_read_tokens') or 0,
                    'total': res.get('total_tokens') or 0,
                },
                'reviewWaitedMs': review_waited_ms,
                'curatorRan': curator_ran,
                'soulLoaded': soul_loaded,
                'skillPreloaded': skill_preloaded,
                'libraryInPrompt': library_in_prompt,
                'systemPromptChars': prompt_chars,
                'libraryAfter': mem_after,
                'durationMs': int((time.time() - started) * 1000),
            }
            rec['done'] = True
            reply_payload = reply_obj
            reply_ok = True
        except Exception as e:
            rec['done'] = True
            tb = self.redactor.scrub_text(traceback.format_exc())
            self.log_stderr(f'run_job {job_id} exception:\n{tb}')
            reply_error = self.redactor.scrub_text(f'{type(e).__name__}: {e}')
            reply_tb = tb[-1200:]
        finally:
            self._clear_active_job()
            rec['agent'] = None
            if agent is not None:
                try:
                    agent.close()
                except Exception as e:
                    self.log_stderr(f'agent.close error: {e}')
            if store_handle is not None:
                try:
                    store_handle.close()
                except Exception:
                    pass
            if cluster_key_active or cluster_runtime.has_active_cluster_key():
                cache_err = cluster_runtime.deactivate_cluster_key()
                if cache_err:
                    self.log_stderr(f'MoA cache clear skipped: {cache_err}')
            rec['done'] = True
            self.active_job = None
            self._job_mutex.release()
            # 必须先释放作业槽位再回包：否则下一个作业（如一校结束后立即启动二校、
            # 或排队任务在内核刚空闲时开始）可能在 finally 尚未释放锁时到达，
            # 被误判为「已有校准作业正在运行」；客户端看到的是上一作业已成功结束。
            if reply_ok:
                self.reply(req_id, True, result=reply_payload)
            else:
                self.reply(req_id, False, error=reply_error or '校准作业异常终止', tracebackTail=reply_tb)

    @staticmethod
    def _session_tokens(agent: Any, res: dict[str, Any]) -> dict[str, int]:
        keys = ('input_tokens', 'output_tokens', 'cache_read_tokens', 'total_tokens', 'prompt_tokens', 'completion_tokens')
        out: dict[str, int] = {}
        for k in keys:
            val = getattr(agent, f'session_{k}', None)
            if not isinstance(val, (int, float)):
                val = res.get(k)
            out[k] = int(val or 0)
        return out

    # ---------------- 主循环与生命周期 ----------------

    def handle_command(self, cmd: dict[str, Any]) -> None:
        ctype = cmd.get('type')
        req_id = cmd.get('id')
        params = cmd.get('params') or {}

        if ctype == 'shutdown':
            self.shutdown_requested.set()
            self.reply(req_id, True, okShutdown=True)
            return
        if ctype == 'cancel':
            try:
                self.reply(req_id, True, result=self.do_cancel(params))
            except Exception as e:
                self.reply(req_id, False, error=str(e))
            return
        if ctype == 'debug_stacks':
            self.dump_stacks()
            self.reply(req_id, True, result={'dumped': True})
            return
        if ctype == 'probe':
            self.reply(req_id, True, result={**self.status_snapshot(), **(self.init_info if self.initialized else {})})
            return
        if ctype == 'init':
            if self.initialized and not params.get('forceReinit'):
                self.reply(req_id, True, result=self.init_info, reused=True)
                return
            threading.Thread(target=self._init_bg, args=(req_id, params), daemon=True, name='kernel-init').start()
            return
        if ctype == 'run_job':
            self.run_job_async(req_id, params)
            return
        self.reply(req_id, False, error=f'未知命令类型：{ctype}')

    def dump_stacks(self) -> None:
        frames = sys._current_frames()
        for tid, frame in frames.items():
            self.log_stderr(f'=== THREAD {tid} ===')
            for line in traceback.format_stack(frame):
                self.log_stderr(line.rstrip())

    def _init_bg(self, req_id: Any, params: dict[str, Any]) -> None:
        try:
            info = self.do_init(params)
            self.reply(req_id, True, result=info)
        except Exception as e:
            self.reply(req_id, False, error=self.redactor.scrub_text(str(e)))

    def serve(self) -> None:
        self.hermes_home.mkdir(parents=True, exist_ok=True)
        self.writer.send({'type': 'hello', 'pid': os.getpid(), 'vendorDir': str(self.vendor_dir), 'hermesHome': str(self.hermes_home)})

        stop_reader = threading.Event()

        def _reader() -> None:
            try:
                for msg in iter_frames(self.read_fd):
                    self.cmd_queue.put(msg)
            except Exception as e:
                self.log_stderr(f'pipe reader stopped: {e}')
            finally:
                self.cmd_queue.put({'_eof': True})

        threading.Thread(target=_reader, daemon=True, name='fd3-reader').start()

        while not self.shutdown_requested.is_set():
            try:
                cmd = self.cmd_queue.get(timeout=0.5)
            except queue.Empty:
                continue
            if cmd.get('_eof'):
                # 控制管道关闭（父进程退出）→ 主动退出并清理 MCP 子进程
                break
            try:
                self.handle_command(cmd)
            except Exception as e:
                self.log_stderr(f'handle_command error: {e}')

        # 优雅关闭：中断活动作业、关 MCP 连接
        try:
            self.do_cancel({})
        except Exception:
            pass
        # 给正在退出的作业一点收尾时间
        t0 = time.time()
        while self.active_job is not None and time.time() - t0 < 5:
            time.sleep(0.1)
        try:
            from tools.mcp.manager import shutdown_all_managers
            shutdown_all_managers(timeout=5.0)
        except Exception as e:
            self.log_stderr(f'shutdown_all_managers error: {e}')
        sys.stdout.flush()
        sys.stderr.flush()
        os._exit(0)


class _NullCtx:
    def __enter__(self) -> '_NullCtx':
        return self

    def __exit__(self, *exc: Any) -> None:
        return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--vendor', required=True)
    ap.add_argument('--hermes-home', required=True)
    ap.add_argument('--preset-dir', required=True)
    ap.add_argument('--root', required=True)
    args = ap.parse_args()

    # 首次启动时把 CWD 设在 data/hermes-home 下，避免 Hermes 把测试版仓库根当成项目上下文读取 AGENTS.md
    Path(args.hermes_home).mkdir(parents=True, exist_ok=True)
    os.chdir(args.hermes_home)
    bridge = KernelBridge(args.vendor, args.hermes_home, args.preset_dir, args.root, read_fd=3, write_fd=4)
    bridge.serve()


if __name__ == '__main__':
    main()
