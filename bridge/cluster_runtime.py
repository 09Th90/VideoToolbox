"""集群模式（MoA）密钥的进程内传递。

不修改 vendor 快照：启动时对 hermes_cli.runtime_provider.resolve_runtime_provider 做
薄包装，仅在作业运行期间把当前集群密钥作为 explicit_api_key 注入 custom:calib-cluster
provider 的解析参数；密钥不进入 os.environ、命令行或 config.yaml。
"""
from __future__ import annotations

import threading
from contextlib import nullcontext
from typing import Any, Callable, Optional

_CLUSTER_PROVIDERS = frozenset({'custom:calib-cluster', 'calib-cluster'})

_lock = threading.RLock()
_active_cluster_key = ''
_original_resolve: Optional[Callable[..., dict[str, Any]]] = None
_installed = False


def install_resolver() -> bool:
    """幂等安装 resolver 包装；返回本次是否完成了安装（此前已安装返回 False）。"""
    global _original_resolve, _installed
    with _lock:
        if _installed:
            return False
        from hermes_cli import runtime_provider as _rp

        current = getattr(_rp, 'resolve_runtime_provider', None)
        if current is None or not callable(current):
            raise RuntimeError('hermes_cli.runtime_provider.resolve_runtime_provider 不可用')
        if getattr(current, '_vt_cluster_wrapped', False):
            _original_resolve = getattr(current, '_vt_cluster_original', None)
            _installed = True
            return False

        original = current
        _original_resolve = original

        def resolve_runtime_provider(
            *,
            requested: Optional[str] = None,
            explicit_api_key: Optional[str] = None,
            explicit_base_url: Optional[str] = None,
            target_model: Optional[str] = None,
        ) -> dict[str, Any]:
            key = current_cluster_key_for(requested)
            if key and not str(explicit_api_key or '').strip():
                explicit_api_key = key
            target = _original_resolve or original
            return target(
                requested=requested,
                explicit_api_key=explicit_api_key,
                explicit_base_url=explicit_base_url,
                target_model=target_model,
            )

        setattr(resolve_runtime_provider, '_vt_cluster_wrapped', True)
        setattr(resolve_runtime_provider, '_vt_cluster_original', original)
        _rp.resolve_runtime_provider = resolve_runtime_provider
        _installed = True
        return True


def uninstall_resolver() -> None:
    """测试或关闭时还原原始 resolver（不修改 vendor 文件）。"""
    global _original_resolve, _installed
    with _lock:
        if not _installed:
            return
        try:
            from hermes_cli import runtime_provider as _rp

            if _original_resolve is not None and getattr(_rp.resolve_runtime_provider, '_vt_cluster_wrapped', False):
                _rp.resolve_runtime_provider = _original_resolve
        except Exception:
            pass
        _original_resolve = None
        _installed = False


def current_cluster_key_for(requested: Optional[str]) -> str:
    req = str(requested or '').strip().lower()
    if req not in _CLUSTER_PROVIDERS:
        return ''
    with _lock:
        return _active_cluster_key


def clear_moa_caches() -> Optional[str]:
    """清除 MoA 的 preset/runtime TTL 缓存，避免密钥或配置跨作业残留。返回错误文本（无错误为空）。"""
    try:
        from agent import moa_loop as _moa_loop
    except Exception as e:
        return str(e)
    try:
        with getattr(_moa_loop, '_runtime_cache_lock', nullcontext()):
            _moa_loop._runtime_cache.clear()
        with getattr(_moa_loop, '_preset_cache_lock', nullcontext()):
            _moa_loop._preset_cache.clear()
    except Exception as e:
        return str(e)
    return None


def activate_cluster_key(key: str) -> Optional[str]:
    """设置当前作业内存密钥并先清空 MoA 缓存；返回清理缓存时的错误文本（无错误为空）。"""
    global _active_cluster_key
    with _lock:
        _active_cluster_key = str(key or '').strip()
    return clear_moa_caches()


def deactivate_cluster_key() -> Optional[str]:
    """作业结束/异常/取消时清空内存密钥并清理 MoA 缓存；返回清理缓存时的错误文本。"""
    global _active_cluster_key
    with _lock:
        _active_cluster_key = ''
    return clear_moa_caches()


def has_active_cluster_key() -> bool:
    with _lock:
        return bool(_active_cluster_key)


def is_installed() -> bool:
    with _lock:
        return _installed
