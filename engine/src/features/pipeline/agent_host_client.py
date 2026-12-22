# -*- coding: utf-8 -*-

"""Python 流水线到 TS Agent Host 的 stdio NDJSON 客户端。"""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Callable


# 上下文窗口启发兜底（与 apps/desktop/src/shared/ai-model-caps.ts 的 FALLBACK_RULES 保持同步）：
# 顺序匹配前缀，先命中先生效；值取官方模型信息页公布的「上下文长度」最大值。
_MODEL_CONTEXT_RULES = (
    ("deepseek-v4.1", 1_000_000),
    ("deepseek-v4", 1_000_000),
    ("deepseek", 128_000),
    ("glm-5.4", 1_048_576),
    ("glm-5", 1_048_576),
    ("glm-4.7", 200_000),
    ("glm", 128_000),
    ("kimi", 256_000),
    ("moonshot", 256_000),
    ("minimax", 245_000),
    ("qwen4", 1_000_000),
    ("qwen3.8", 1_000_000),
    ("qwen3.7", 1_000_000),
    ("qwen3.6", 1_000_000),
    ("qwen", 128_000),
    ("hunyuan", 128_000),
    ("ernie", 128_000),
    ("doubao", 128_000),
    ("gpt", 128_000),
    ("o3", 200_000),
    ("o4", 200_000),
)
_DEFAULT_CONTEXT_TOKENS = 128_000

# 单次输出上限启发兜底（与 ai-model-caps.ts 的 FALLBACK_RULES.maxOutputTokens 保持同步）：
# 取官方模型信息页公布的「最大输出长度」。
_MODEL_OUTPUT_RULES = (
    ("deepseek-v4.1", 393_216),
    ("deepseek-v4", 393_216),
    ("deepseek", 32_768),
    ("glm-5.4", 131_072),
    ("glm-5", 131_072),
    ("glm-4.7", 32_768),
    ("glm", 16_384),
    ("kimi", 32_768),
    ("moonshot", 16_384),
    ("minimax", 32_768),
    ("qwen4", 262_144),
    ("qwen3.8", 131_072),
    ("qwen3.7", 65_536),
    ("qwen3.6", 65_536),
    ("qwen", 32_768),
    ("hunyuan", 16_384),
    ("ernie", 16_384),
    ("doubao", 32_768),
    ("gpt", 16_384),
    ("o3", 32_768),
    ("o4", 32_768),
)
_DEFAULT_OUTPUT_TOKENS = 16_384
_OUTPUT_MIN = 512
_OUTPUT_MAX = 1_048_576


def _positive_int(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)) and value > 0:
        return int(value)
    return 0


def _context_tokens_for_model(model: str) -> int:
    mid = (model or "").strip().lower()
    for prefix, tokens in _MODEL_CONTEXT_RULES:
        if mid.startswith(prefix):
            return tokens
    return _DEFAULT_CONTEXT_TOKENS


def _output_tokens_for_model(model: str) -> int:
    mid = (model or "").strip().lower()
    for prefix, tokens in _MODEL_OUTPUT_RULES:
        if mid.startswith(prefix):
            return tokens
    return _DEFAULT_OUTPUT_TOKENS


def _endpoint_output_tokens(settings: dict[str, Any], model: str) -> int:
    """端点发现快照里当前模型的 maxOutputTokens：仅同模型且 source=endpoint 才信。"""
    ai = settings.get("ai") if isinstance(settings.get("ai"), dict) else {}
    discovered = ai.get("discovered") if isinstance(ai.get("discovered"), dict) else {}
    if str(discovered.get("model") or "").strip() != (model or "").strip():
        return 0
    if discovered.get("source") != "endpoint":
        return 0
    models = discovered.get("models") if isinstance(discovered.get("models"), list) else []
    for item in models:
        if not isinstance(item, dict):
            continue
        if str(item.get("id") or "").strip() == (model or "").strip():
            return _positive_int(item.get("maxOutputTokens"))
    return 0


def resolve_max_output_tokens(
    settings: dict[str, Any], model: str, config: dict[str, Any] | None = None
) -> int:
    """单次输出上限：calibAdvanced.maxTokens（0=自动）→ 模型最大输出（端点快照 → 兜底表）。"""
    manual = 0
    if isinstance(config, dict):
        advanced = config.get("calibAdvanced") if isinstance(config.get("calibAdvanced"), dict) else {}
        manual = _positive_int(advanced.get("maxTokens"))
    if manual > 0:
        return max(_OUTPUT_MIN, min(_OUTPUT_MAX, manual))
    endpoint = _endpoint_output_tokens(settings, model)
    if endpoint > 0:
        return max(_OUTPUT_MIN, min(_OUTPUT_MAX, endpoint))
    return max(_OUTPUT_MIN, min(_OUTPUT_MAX, _output_tokens_for_model(model)))


def resolve_context_tokens(settings: dict[str, Any], model: str) -> int:
    """上下文窗口自动解析：ai.contextTokens（0=自动）→ 旧配置 calib_context_tokens
    → 端点发现快照（同模型且 source=endpoint）→ 模型兜底表。"""
    ai = settings.get("ai") if isinstance(settings.get("ai"), dict) else {}
    manual = _positive_int(ai.get("contextTokens")) or _positive_int(settings.get("calib_context_tokens"))
    if manual:
        return manual
    discovered = ai.get("discovered") if isinstance(ai.get("discovered"), dict) else {}
    if (
        str(discovered.get("model") or "").strip() == model
        and discovered.get("source") == "endpoint"
        and _positive_int(discovered.get("contextTokens")) > 0
    ):
        return _positive_int(discovered.get("contextTokens"))
    return _context_tokens_for_model(model)


def resolve_host_paths(engine_root: str) -> dict[str, str]:
    root = Path(engine_root)
    resources = root.parent if root.name.lower() == "python-engine" else root.parent.parent
    repo = root.parent if root.name.lower() == "engine" else root
    entry_candidates = [
        repo / "apps" / "agent-host" / "dist" / "agent-host.cjs",
        resources / "agent-host" / "agent-host.cjs",
        resources / "app.asar.unpacked" / "agent-host" / "agent-host.cjs",
        root / "agent-host" / "agent-host.cjs",
    ]
    server_candidates = [
        repo / "python" / "calib_mcp_server.py",
        resources / "python" / "calib_mcp_server.py",
        resources / "app.asar.unpacked" / "python" / "calib_mcp_server.py",
        root / "python" / "calib_mcp_server.py",
    ]
    entry = next((str(p) for p in entry_candidates if p.is_file()), "")
    server = next((str(p) for p in server_candidates if p.is_file()), "")
    node = root / "tools" / "node.exe"
    if not node.is_file():
        node = root / "tools" / "node"
    return {"entry": entry, "node": str(node), "server": server}


def load_proposer(data_root: str) -> dict[str, Any]:
    """从原生设置仓读取 AI 角色；密钥只留在本进程内存。"""
    kind = (os.environ.get("VT_CALIB_PROPOSER_KIND") or "agent").strip().lower()
    if kind in ("noop", "marker"):
        return {"kind": kind}
    base = Path(data_root)
    settings: dict[str, Any] = {}
    for path in (base / "userData" / "settings.json", base / "data" / "ai_config.json"):
        try:
            value = json.loads(path.read_text(encoding="utf-8-sig"))
            if isinstance(value, dict):
                settings = value
                break
        except (OSError, ValueError):
            continue
    ai = settings.get("ai") if isinstance(settings.get("ai"), dict) else {}
    base_url = str(ai.get("baseUrl") or settings.get("base_url") or "").strip()
    model = str(ai.get("textModel") or settings.get("model") or "").strip()
    api_key = str(ai.get("secret") or settings.get("api_key") or settings.get("token") or "").strip()
    if not api_key:
        for path in (base / "data" / "credentials.json", base / "credentials.json"):
            try:
                credentials = json.loads(path.read_text(encoding="utf-8-sig"))
            except (OSError, ValueError):
                continue
            if isinstance(credentials, dict):
                api_key = str(credentials.get("api_key") or credentials.get("calib_api_key") or "").strip()
                if api_key:
                    break
    if not base_url or not model or not api_key:
        return {
            "kind": "agent",
            "ai": {"roles": {}},
            "configError": "AI 配置不完整：请在设置页填写接口地址、文本模型与 API Key",
        }
    base_url = base_url.rstrip("/")
    if base_url.lower().endswith("/chat/completions"):
        base_url = base_url[: -len("/chat/completions")]
    app_config: dict[str, Any] = {}
    for conf_path in (base / "userData" / "config.json", base / "config.json"):
        try:
            value = json.loads(conf_path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        if isinstance(value, dict):
            app_config = value
            break
    role = {
        "baseUrl": base_url,
        "apiKey": api_key,
        "model": model,
        "temperature": 0.2,
        "maxTokens": resolve_max_output_tokens(settings, model, app_config),
        "timeoutMs": 180000,
    }
    return {
        "kind": "agent",
        "style": "rewrite",
        "ai": {"roles": {"proposer": role}},
        "contextTokens": resolve_context_tokens(settings, model),
        "singleShot": True,
    }


class AgentHostRestarted(RuntimeError):
    """Host 进程在请求等待期间退出；调用方可按幂等语义重试或恢复。"""


class AgentHostClient:
    def __init__(
        self,
        entry: str,
        node: str,
        env: dict[str, str] | None = None,
        log: Callable[[str], None] | None = None,
        on_event: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        self.entry = entry
        self.node = node
        self.env = dict(env or {})
        self.log = log or (lambda _text: None)
        self.host_log_path = self.env.get("VT_HOST_LOG", "")
        self.on_event = on_event
        self._lock = threading.RLock()
        self._pending: dict[str, dict[str, Any]] = {}
        self._seq = 0
        self._proc: subprocess.Popen[str] | None = None
        self._stdout_thread: threading.Thread | None = None
        self._stderr_thread: threading.Thread | None = None
        self._watcher_thread: threading.Thread | None = None
        self._generation = 0
        self._closed = False

    def _host_log(self, text: str) -> None:
        if not self.host_log_path:
            return
        try:
            os.makedirs(os.path.dirname(self.host_log_path), exist_ok=True)
            with open(self.host_log_path, "a", encoding="utf-8") as handle:
                handle.write("%s %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), text))
        except OSError:
            pass

    def _ensure_process(self) -> None:
        with self._lock:
            if self._closed:
                raise RuntimeError("Agent Host 客户端已关闭")
            if self._proc is not None and self._proc.poll() is None:
                return
            if self._proc is not None:
                # 旧进程已退出：先让它的 pending 请求快速失败，避免等 15 秒 RPC 超时。
                self._fail_pending_for_proc(self._proc)
                self._proc = None
            if not self.entry or not os.path.isfile(self.entry):
                raise RuntimeError(f"Agent Host 入口不存在：{self.entry}")
            if not self.node or not os.path.isfile(self.node):
                raise RuntimeError(f"Agent Host Node 运行时不存在：{self.node}")
            env = dict(os.environ)
            env.update(self.env)
            env["VT_HOST_TRANSPORT"] = "stdio"
            env["PYTHONUTF8"] = "1"
            env["PYTHONIOENCODING"] = "utf-8"
            kwargs: dict[str, Any] = {}
            if os.name == "nt":
                kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            self._proc = subprocess.Popen(
                [self.node, self.entry],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                env=env,
                **kwargs,
            )
            self._generation += 1
            generation = self._generation
            self._stdout_thread = threading.Thread(target=self._read_stdout, args=(self._proc,), daemon=True)
            self._stderr_thread = threading.Thread(target=self._read_stderr, args=(self._proc,), daemon=True)
            self._watcher_thread = threading.Thread(target=self._watch_process, args=(self._proc, generation), daemon=True)
            self._stdout_thread.start()
            self._stderr_thread.start()
            self._watcher_thread.start()
            self.log("[Agent Host] 已启动 pid=%s generation=%s" % (self._proc.pid, generation))
            self._host_log("Host 启动 pid=%s generation=%s" % (self._proc.pid, generation))

    def _read_stdout(self, proc: subprocess.Popen[str]) -> None:
        if proc.stdout is None:
            return
        for line in proc.stdout:
            text = line.strip()
            if not text:
                continue
            try:
                message = json.loads(text)
            except ValueError:
                self.log("[Agent Host] 非法响应：%s" % text[:200])
                continue
            if not isinstance(message, dict):
                continue
            request_id = message.get("id")
            if request_id:
                with self._lock:
                    pending = self._pending.pop(str(request_id), None)
                if pending is not None:
                    if message.get("error"):
                        pending["error"] = RuntimeError(str(message["error"].get("message") or message["error"]))
                    else:
                        pending["result"] = message.get("result")
                    pending["event"].set()
                continue
            if message.get("method") and self.on_event:
                try:
                    self.on_event(message)
                except Exception as exc:  # noqa: BLE001
                    self.log("[Agent Host] 事件处理失败：%s" % exc)

    def _read_stderr(self, proc: subprocess.Popen[str]) -> None:
        if proc.stderr is None:
            return
        for line in proc.stderr:
            text = line.rstrip()
            if text:
                self.log("[Agent Host] " + text)
                self._host_log("stderr " + text)

    def _watch_process(self, proc: subprocess.Popen[str], generation: int) -> None:
        """Host 退出时立刻失败旧进程的 pending 请求，而不是等 RPC 超时。"""
        try:
            code = proc.wait()
        except Exception as exc:  # noqa: BLE001
            code = -1
            self.log("[Agent Host] 等待进程退出失败 pid=%s：%s" % (proc.pid, exc))
        with self._lock:
            if self._proc is proc:
                self._proc = None
            pending = self._fail_pending_for_proc(proc)
            closed = self._closed
        self.log(
            "[Agent Host] 进程退出 pid=%s generation=%s code=%s pending=%s%s"
            % (proc.pid, generation, code, pending, "（客户端关闭）" if closed else "")
        )
        self._host_log(
            "Host 退出 pid=%s generation=%s code=%s pending=%s%s"
            % (proc.pid, generation, code, pending, "（客户端关闭）" if closed else "")
        )

    def _fail_pending_for_proc(self, proc: subprocess.Popen[str]) -> int:
        """在锁内调用：把发往指定 Host 进程的请求全部以 AgentHostRestarted 结束。"""
        failed = 0
        for request_id, pending in list(self._pending.items()):
            if pending.get("proc") is not proc:
                continue
            self._pending.pop(request_id, None)
            pending["error"] = AgentHostRestarted("Agent Host 进程已退出，请求中断")
            pending["event"].set()
            failed += 1
        return failed

    def request(self, method: str, params: dict[str, Any] | None = None, timeout: float = 30.0) -> Any:
        self._ensure_process()
        with self._lock:
            self._seq += 1
            request_id = "py-%d" % self._seq
            pending = {"event": threading.Event(), "result": None, "error": None, "proc": self._proc}
            self._pending[request_id] = pending
            proc = self._proc
        payload = {"id": request_id, "method": method}
        if params is not None:
            payload["params"] = params
        try:
            if proc is None or proc.stdin is None:
                raise RuntimeError("Agent Host stdin 不可用")
            proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
            proc.stdin.flush()
        except Exception as exc:  # noqa: BLE001
            with self._lock:
                self._pending.pop(request_id, None)
            raise RuntimeError("Agent Host 请求发送失败：%s" % exc) from exc
        if not pending["event"].wait(timeout):
            with self._lock:
                self._pending.pop(request_id, None)
            raise TimeoutError("Agent Host RPC 超时：%s" % method)
        if pending["error"]:
            raise pending["error"]
        return pending["result"]

    def lineage_start(self, params: dict[str, Any]) -> dict[str, Any]:
        return self.request("calib.lineage.start", params, 30)

    def lineage_status(self, lineage_id: str, work_root: str | None = None) -> dict[str, Any]:
        params: dict[str, Any] = {"lineageId": lineage_id}
        if work_root:
            params["workRoot"] = work_root
        # Host 重启瞬间的 status 是幂等查询：自动拉起新 Host 后重试一次，
        # 避免把「Host 正在初始化」误判成任务失败。
        for attempt in range(2):
            try:
                return self.request("calib.lineage.status", params, 15)
            except AgentHostRestarted:
                if attempt:
                    raise
                self.log("[Agent Host] status 遇到 Host 重启，自动拉起后重试：%s" % lineage_id)
        raise RuntimeError("Agent Host status 重试失败")

    def lineage_cancel(self, lineage_id: str) -> dict[str, Any]:
        return self.request("calib.lineage.cancel", {"lineageId": lineage_id}, 15)

    def lineage_resume(
        self,
        lineage_id: str,
        params: dict[str, Any] | None = None,
        work_root: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"lineageId": lineage_id}
        if params:
            payload["params"] = params
        if work_root:
            payload["workRoot"] = work_root
        return self.request("calib.lineage.resume", payload, 15)

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            proc = self._proc
            self._proc = None
            for pending in self._pending.values():
                pending["error"] = RuntimeError("Agent Host 客户端已关闭")
                pending["event"].set()
            self._pending.clear()
        if proc is None:
            return
        try:
            if proc.stdin:
                proc.stdin.write(json.dumps({"id": "py-shutdown", "method": "host.shutdown"}) + "\n")
                proc.stdin.flush()
            proc.wait(timeout=3)
        except Exception:  # noqa: BLE001
            try:
                proc.kill()
            except OSError:
                pass
