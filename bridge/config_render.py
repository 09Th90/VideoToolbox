"""内核配置渲染：把设置与预设模板渲染为 HERMES_HOME/config.yaml（无明文密钥）。"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any


def cluster_plan(cfg: dict[str, Any]) -> tuple[bool, list[str], str]:
    ai = cfg.get('ai') or {}
    calib = cfg.get('calib') or {}
    main_model = str(ai.get('textModel') or '').strip()
    enabled = bool(calib.get('clusterEnabled'))
    raw = calib.get('clusterModels') or []
    if isinstance(raw, str):
        raw = raw.replace('，', ',').replace(';', ',').replace('；', ',').replace('\n', ',').split(',')
    models: list[str] = []
    seen: set[str] = set()
    if isinstance(raw, list):
        for item in raw:
            name = str(item or '').strip()
            if not name or name in seen or name == main_model:
                continue
            seen.add(name)
            models.append(name)
            if len(models) >= 8:
                break
    return enabled, models, main_model


def render_config(
    cfg: dict[str, Any],
    *,
    root_dir: Path,
    preset_dir: Path,
    hermes_home: Path,
) -> Path:
    ai = cfg.get('ai') or {}
    calib = cfg.get('calib') or {}
    hermes = cfg.get('hermes') or {}
    mcp = cfg.get('mcp') or {}

    python_exe = mcp.get('pythonExe') or str(root_dir / '.runtime' / 'hermes-venv' / 'Scripts' / 'python.exe')
    server_py = mcp.get('serverPath') or str(root_dir / 'tools' / 'python' / 'calib_mcp_server.py')
    engine_dir = mcp.get('engineDir') or str(root_dir / 'engine')
    kb_path = root_dir / 'subtitle_learned_kb.json'
    kb_root = root_dir / 'kb'
    model = str(ai.get('textModel') or '').strip()
    base_url = str(ai.get('baseUrl') or '').strip()
    effort = str(calib.get('reasoningEffort') or 'high').strip()
    bg_enabled = bool(hermes.get('backgroundReview', True))
    cluster_enabled, cluster_models, _ = cluster_plan(cfg)
    use_cluster = bool(cluster_enabled and cluster_models and base_url and model)
    if use_cluster:
        provider_block = {
            'calib-cluster': {
                'name': 'calib-cluster',
                'base_url': base_url,
                'default_model': model,
            }
        }
        moa_block = {
            'default_preset': 'calib-cluster',
            'presets': {
                'calib-cluster': {
                    'enabled': True,
                    'reference_models': [
                        {'provider': 'custom:calib-cluster', 'model': item} for item in cluster_models
                    ],
                    'aggregator': {'provider': 'custom:calib-cluster', 'model': model},
                    'fanout': 'every_n:3',
                }
            },
        }
        cluster_yaml = (
            'providers: ' + json.dumps(provider_block, ensure_ascii=False)
            + '\nmoa: ' + json.dumps(moa_block, ensure_ascii=False)
        )
    else:
        cluster_yaml = ''

    active_job_file = hermes_home / 'active_job.json'
    tpl_path = preset_dir / 'config.template.yaml'
    if not tpl_path.is_file():
        raise RuntimeError(f'缺少配置模板：{tpl_path}')
    tpl = tpl_path.read_text(encoding='utf-8')
    repl = {
        '{{MODEL_JSON}}': json.dumps(model, ensure_ascii=False),
        '{{BASE_URL_JSON}}': json.dumps(base_url, ensure_ascii=False),
        '{{REASONING_JSON}}': json.dumps(effort, ensure_ascii=False),
        '{{BACKGROUND_REVIEW_JSON}}': 'true' if bg_enabled else 'false',
        '{{PYTHON_EXE_JSON}}': json.dumps(python_exe, ensure_ascii=False),
        '{{MCP_SERVER_JSON}}': json.dumps(server_py, ensure_ascii=False),
        '{{ENGINE_DIR_JSON}}': json.dumps(engine_dir, ensure_ascii=False),
        '{{ROOT_DIR_JSON}}': json.dumps(str(root_dir), ensure_ascii=False),
        '{{KB_PATH_JSON}}': json.dumps(str(kb_path), ensure_ascii=False),
        '{{KB_ROOT_JSON}}': json.dumps(str(kb_root), ensure_ascii=False),
        '{{ACTIVE_JOB_FILE_JSON}}': json.dumps(str(active_job_file), ensure_ascii=False),
        '{{CLUSTER_CONFIG_YAML}}': cluster_yaml,
    }
    for k, v in repl.items():
        tpl = tpl.replace(k, v)
    if re.search(r'\{\{[A-Z0-9_]+\}\}', tpl):
        raise RuntimeError('config.template.yaml 存在未替换的占位符')
    hermes_home.mkdir(parents=True, exist_ok=True)
    out = hermes_home / 'config.yaml'
    out.write_text(tpl, encoding='utf-8')
    return out
