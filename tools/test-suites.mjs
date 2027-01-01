/**
 * 测试与门禁唯一注册表（由 tools/test-runner.mjs 消费）。
 *
 * 每条声明：id、suite、domain、kind、目标、cwd、timeoutMs，以及是否依赖 build / Electron / Python。
 * 历史根脚本映射在 LEGACY_SCRIPT_MAP，已退役命令及原因在 RETIRED_SCRIPTS。
 * 本文件由人工维护；改测试目标时只改这里，不再往根 package.json 加零散脚本。
 */
export const TEST_SUITES = ['unit', 'ipc', 'parity', 'e2e', 'gate']

/** @type {ReadonlyArray<import('./test-runner.mjs').TestEntry>} */
export const TEST_ENTRIES = Object.freeze([
  {
    "id": "test:p0",
    "suite": "gate",
    "domain": "p0",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/p0-gate.mjs",
    "args": [],
    "defaultGate": false
  },
  {
    "id": "gate:g1",
    "suite": "gate",
    "domain": "g1",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/g1-gate.mjs",
    "args": [],
    "defaultGate": false
  },
  {
    "id": "golden:check",
    "suite": "gate",
    "domain": "golden",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/baseline/golden-manifest.mjs",
    "args": [
      "--check"
    ],
    "defaultGate": false
  },
  {
    "id": "test:calib",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/subtitle/calib-python-equivalence.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:subtitle:contract",
    "suite": "ipc",
    "domain": "subtitle",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/subtitle/contract.test.ts"
    ]
  },
  {
    "id": "test:subtitle:batch",
    "suite": "unit",
    "domain": "subtitle",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/subtitle/translate-batch-scan.test.ts",
      "tools/subtitle/translate-queue.test.ts"
    ]
  },
  {
    "id": "test:subtitle:python",
    "suite": "e2e",
    "domain": "subtitle",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/subtitle/python.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:subtitle:electron",
    "suite": "e2e",
    "domain": "subtitle",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/subtitle/electron-ipc-check.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:subtitle:plug",
    "suite": "e2e",
    "domain": "subtitle",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/subtitle/subtitle-plug-test.mjs",
    "args": [],
    "requiresElectron": true
  },
  {
    "id": "test:subtitle:prefs",
    "suite": "ipc",
    "domain": "subtitle",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/subtitle/transcribe-prefs.test.ts"
    ]
  },
  {
    "id": "test:smoke",
    "suite": "e2e",
    "domain": "smoke",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/electron_smoke.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:ui",
    "suite": "e2e",
    "domain": "ui",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/electron_ui_smoke.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:window:dblclick",
    "suite": "e2e",
    "domain": "window",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/window/titlebar-dblclick-check.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:settings",
    "suite": "ipc",
    "domain": "settings",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/settings-contract.test.ts",
      "tools/settings/calib-boundary.test.ts",
      "tools/settings/settings-secret.test.ts",
      "tools/settings/python-runtime.test.ts",
      "tools/settings/config-ownership.test.ts",
      "tools/settings/portable-paths.test.ts",
      "tools/settings/settings-actions.test.ts",
      "tools/settings/dependency-paths.test.ts"
    ]
  },
  {
    "id": "test:deps",
    "suite": "ipc",
    "domain": "deps",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/dependency-paths.test.ts",
      "tools/settings/python-runtime.test.ts",
      "tools/settings/portable-paths.test.ts"
    ]
  },
  {
    "id": "test:settings:paths",
    "suite": "ipc",
    "domain": "settings",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/portable-paths.test.ts",
      "tools/settings/temp-cleanup.test.ts"
    ]
  },
  {
    "id": "test:shell:reveal",
    "suite": "ipc",
    "domain": "editor",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/reveal.test.ts"
    ]
  },
  {
    "id": "repo:hygiene",
    "suite": "gate",
    "domain": "repo",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/maintenance/check-repo-hygiene.mjs",
    "args": [],
    "defaultGate": true
  },
  {
    "id": "test:settings:discover",
    "suite": "ipc",
    "domain": "settings",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/model-discover.test.ts"
    ]
  },
  {
    "id": "test:ipc",
    "suite": "ipc",
    "domain": "ipc",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/ipc-contract.test.ts",
      "apps/desktop/src/main/ipc/ipc-registry.test.ts",
      "tools/gates/contract-boundaries.test.ts"
    ]
  },
  {
    "id": "test:status-info",
    "suite": "ipc",
    "domain": "app",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/status-info/status-info.test.ts",
      "tools/status-info/status-service-real.test.ts"
    ]
  },
  {
    "id": "test:status-info:electron",
    "suite": "e2e",
    "domain": "app",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/status-info/status-info-electron-real.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:home",
    "suite": "ipc",
    "domain": "app",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/home/home-contract.test.ts"
    ]
  },
  {
    "id": "test:home:electron",
    "suite": "e2e",
    "domain": "app",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/home/home-electron-check.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:home:plug",
    "suite": "e2e",
    "domain": "app",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/home/home-plug-test.mjs",
    "args": [],
    "requiresElectron": true
  },
  {
    "id": "test:blocks:self",
    "suite": "gate",
    "domain": "blocks",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/check-blocks.mjs",
    "args": [
      "--self-test"
    ],
    "defaultGate": false
  },
  {
    "id": "test:blocks:scan",
    "suite": "gate",
    "domain": "blocks",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/check-blocks.mjs",
    "args": [
      "--root",
      ".",
      "--json"
    ],
    "defaultGate": true
  },
  {
    "id": "test:blocks:positive",
    "suite": "gate",
    "domain": "blocks",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/check-blocks-positive.mjs",
    "args": [],
    "defaultGate": false
  },
  {
    "id": "test:csp",
    "suite": "gate",
    "domain": "csp",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "defaultGate": true,
    "script": "tools/gates/check-csp.mjs",
    "args": [],
    "requiresBuild": true
  },
  {
    "id": "test:csp:self",
    "suite": "gate",
    "domain": "csp",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/check-csp.mjs",
    "args": [
      "--self-test"
    ],
    "defaultGate": false
  },
  {
    "id": "test:syntax",
    "suite": "gate",
    "domain": "syntax",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/check-syntax.mjs",
    "args": [],
    "defaultGate": true
  },
  {
    "id": "test:workspace:graph",
    "suite": "gate",
    "domain": "workspace",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/check-workspace-graph.mjs",
    "args": [],
    "defaultGate": true
  },
  {
    "id": "test:settings:python",
    "suite": "ipc",
    "domain": "settings",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/settings-python.test.ts"
    ]
  },
  {
    "id": "test:python-cli",
    "suite": "ipc",
    "domain": "python-cli",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/python-cli.test.ts"
    ]
  },
  {
    "id": "test:settings:actions",
    "suite": "ipc",
    "domain": "settings",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/settings-actions.test.ts"
    ]
  },
  {
    "id": "test:automation:ops",
    "suite": "unit",
    "domain": "automation",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/automation/automation-ops.test.ts"
    ]
  },
  {
    "id": "test:agent:host",
    "suite": "unit",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/agent/agent-host-control.test.ts"
    ]
  },
  {
    "id": "test:host-supervisor",
    "suite": "unit",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/agent/host-supervisor.test.ts"
    ]
  },
  {
    "id": "test:daemon:supervisor",
    "suite": "unit",
    "domain": "daemon",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/daemon/stdio-daemon-supervisor.test.ts"
    ]
  },
  {
    "id": "test:node:core",
    "suite": "unit",
    "domain": "node",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/python-cli.test.ts",
      "tools/agent/host-supervisor.test.ts",
      "tools/settings/quit-cleanup.test.ts",
      "tools/daemon/stdio-daemon-supervisor.test.ts",
      "tools/daemon/node-stdio-transport.test.ts",
      "tools/agent/agent-host-control.test.ts",
      "tools/gates/dev-chain-contract.test.ts",
      "tools/gates/contract-boundaries.test.ts",
      "tools/gates/test-suites-contract.test.mjs",
      "tools/release/verify-release.test.ts"
    ]
  },
  {
    "id": "test:hermes:bridge",
    "suite": "unit",
    "domain": "hermes",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/hermes/hermes-bridge.test.ts"
    ]
  },
  {
    "id": "test:fake:bili",
    "suite": "unit",
    "domain": "fake",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/fake-bili/selftest.mjs",
    "args": []
  },
  {
    "id": "test:settings:real",
    "suite": "e2e",
    "domain": "settings",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/electron_settings_real_smoke.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:settings:plug",
    "suite": "e2e",
    "domain": "settings",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/settings/settings-plug-test.mjs",
    "args": [],
    "requiresElectron": true
  },
  {
    "id": "test:settings:electron",
    "suite": "e2e",
    "domain": "settings",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/electron_settings_smoke.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:jobs",
    "suite": "unit",
    "domain": "jobs",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/jobs/job-manager.test.ts"
    ]
  },
  {
    "id": "test:media:unit",
    "suite": "unit",
    "domain": "media",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/media/media-service.test.ts"
    ]
  },
  {
    "id": "test:media:python",
    "suite": "e2e",
    "domain": "media",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/media/python.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:media:electron",
    "suite": "e2e",
    "domain": "media",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/media/electron-ipc-check.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:media:plug",
    "suite": "e2e",
    "domain": "media",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/media/media-plug-test.mjs",
    "args": [],
    "requiresElectron": true
  },
  {
    "id": "test:editor:python",
    "suite": "e2e",
    "domain": "editor",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/editor/python.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:editor:unit",
    "suite": "unit",
    "domain": "editor",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/editor/editor-service.test.ts",
      "tools/editor/player-daemon.test.ts",
      "tools/editor/overlay-model.test.ts",
      "tools/editor/export-modal.test.ts",
      "tools/editor/close-guard.test.ts"
    ]
  },
  {
    "id": "test:editor:electron",
    "suite": "e2e",
    "domain": "editor",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/editor/electron-editor-check.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:editor:plug",
    "suite": "e2e",
    "domain": "editor",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/editor/editor-plug-test.mjs",
    "args": [],
    "requiresElectron": true
  },
  {
    "id": "test:library:python",
    "suite": "e2e",
    "domain": "library",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/library/python.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:pipeline:python",
    "suite": "e2e",
    "domain": "pipeline",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/pipeline/python.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:pipeline:daemon",
    "suite": "unit",
    "domain": "daemon",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/pipeline/daemon.test.ts"
    ]
  },
  {
    "id": "test:pipeline:log-history",
    "suite": "unit",
    "domain": "pipeline",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 60000,
    "files": [
      "tools/pipeline/log-history.test.ts"
    ]
  },
  {
    "id": "test:pipeline:e2e",
    "suite": "e2e",
    "domain": "pipeline",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/pipeline/e2e.test.ts"
    ]
  },
  {
    "id": "test:pipeline:plug",
    "suite": "e2e",
    "domain": "pipeline",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/pipeline/pipeline-plug-test.mjs",
    "args": [],
    "requiresElectron": true
  },
  {
    "id": "test:pipeline:shots",
    "suite": "e2e",
    "domain": "pipeline",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/pipeline/electron-pipeline-shots.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:library:contract",
    "suite": "ipc",
    "domain": "library",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/library/contract.test.ts"
    ]
  },
  {
    "id": "test:library:smoke",
    "suite": "e2e",
    "domain": "library",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/library/electron-library-smoke.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:library:plug",
    "suite": "e2e",
    "domain": "library",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/library/library-plug-test.mjs",
    "args": [],
    "requiresElectron": true
  },
  {
    "id": "test:library:shots",
    "suite": "e2e",
    "domain": "library",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/library/electron-library-shots.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:transparent",
    "suite": "e2e",
    "domain": "transparent",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/electron_transparent_check.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:live:contract",
    "suite": "ipc",
    "domain": "live",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/live/contract.test.ts"
    ]
  },
  {
    "id": "test:live:python",
    "suite": "e2e",
    "domain": "live",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/live/python.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:live:daemon",
    "suite": "unit",
    "domain": "daemon",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/live/daemon.test.ts"
    ]
  },
  {
    "id": "test:live:overlay-store",
    "suite": "unit",
    "domain": "live",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/live/overlay-store.test.ts"
    ]
  },
  {
    "id": "test:live:electron",
    "suite": "e2e",
    "domain": "live",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/live/electron-overlay-check.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:live:overlay-fit",
    "suite": "e2e",
    "domain": "live",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/live/overlay-fit-check.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:live:shots",
    "suite": "e2e",
    "domain": "live",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/live/electron-live-shots.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "test:live:plug",
    "suite": "e2e",
    "domain": "live",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/live/live-plug-test.mjs",
    "args": [],
    "requiresElectron": true
  },
  {
    "id": "test:live:fingerprint",
    "suite": "e2e",
    "domain": "live",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/live/fingerprint-delta.mjs",
    "args": [],
    "requiresPython": true
  },
  {
    "id": "test:live:regression",
    "suite": "e2e",
    "domain": "live",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 300000,
    "script": "tools/live/run-c4-regression.mjs",
    "args": [],
    "requiresPython": true
  },
  {
    "id": "test:host:paths",
    "suite": "unit",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/agent-host/host-paths.test.ts"
    ]
  },
  {
    "id": "test:host:stdio",
    "suite": "unit",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/agent-host/e2e-stdio.test.ts"
    ]
  },
  {
    "id": "test:host:electron",
    "suite": "e2e",
    "domain": "agent",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/agent-host/electron-host-e2e-run.mjs",
    "args": [],
    "requiresBuild": true
  },
  {
    "id": "test:agent-core",
    "suite": "unit",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/agent-core/agent-core.test.ts"
    ]
  },
  {
    "id": "test:agent:gateway",
    "suite": "unit",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/agent-core/llm-gateway.test.ts"
    ]
  },
  {
    "id": "test:calib:mcp",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/calib-mcp/mcp.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:calib:delegate",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/calib-mcp/delegate.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:calib:rounds",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-rounds/rounds.test.ts"
    ]
  },
  {
    "id": "test:calib:summary",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-rounds/summary.test.ts"
    ]
  },
  {
    "id": "test:host:summary",
    "suite": "e2e",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/agent-host/calib-summary.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:calib:schema",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/calib-mcp/schema-parity.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:wiki:unit",
    "suite": "unit",
    "domain": "wiki",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/wiki/wiki-unit.test.ts",
      "tools/wiki/wiki-search.test.ts",
      "tools/wiki/wiki-port.test.ts",
      "tools/wiki/wiki-roster.test.ts"
    ]
  },
  {
    "id": "test:wiki:security",
    "suite": "unit",
    "domain": "wiki",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/wiki/wiki-security.test.ts"
    ]
  },
  {
    "id": "test:wiki:parity",
    "suite": "e2e",
    "domain": "wiki",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/wiki/wiki-parity.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:wiki:live",
    "suite": "unit",
    "domain": "live",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/wiki/wiki-live.test.ts"
    ]
  },
  {
    "id": "test:calib:host",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/calib-mcp/host-mcp.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:calib:parity",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/calib-mcp/parity.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:calib:workflow",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/calib-workflow/workflow.test.ts",
      "tools/calib-workflow/llm-proposer.test.ts",
      "tools/calib-workflow/adjudication.test.ts",
      "tools/calib-workflow/propose-cache.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:calib:proposer",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-workflow/agent-proposer.test.ts",
      "tools/calib-workflow/term-evidence.test.ts",
      "tools/calib-workflow/audit-anchor-repair.test.ts",
      "tools/calib-workflow/hermes-proposer.test.ts"
    ]
  },
  {
    "id": "test:host:calib",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/agent-host/calib-host.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:host:lineage",
    "suite": "e2e",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/agent-host/calib-lineage.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:host:calib:electron",
    "suite": "e2e",
    "domain": "calib",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/agent-host/electron-calib-e2e-run.mjs",
    "args": [],
    "requiresBuild": true
  },
  {
    "id": "test:calib:memory",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-memory/memory.test.ts"
    ]
  },
  {
    "id": "test:calib:digest",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-memory/digest.test.ts"
    ]
  },
  {
    "id": "test:calib:context",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-context/context.test.ts"
    ]
  },
  {
    "id": "test:calib:learning",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-learning/learning.test.ts"
    ]
  },
  {
    "id": "test:calib:promote",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/calib-mcp/promote.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:host:kb",
    "suite": "e2e",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/agent-host/calib-kb.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:calib:longrun",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/calib-workflow/longrun.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:calib:usage",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-workflow/usage.test.ts"
    ]
  },
  {
    "id": "test:calib:optimization",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-workflow/optimization.test.ts"
    ]
  },
  {
    "id": "test:calib:prefix",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-workflow/full-context-prefix.test.ts"
    ]
  },
  {
    "id": "test:calib:registry",
    "suite": "unit",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/calib-registry/registry.test.ts",
      "tools/calib-registry/anchor.test.ts"
    ]
  },
  {
    "id": "test:calib:workflow:memory",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/calib-workflow/workflow-memory.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:cockpit",
    "suite": "e2e",
    "domain": "cockpit",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/cockpit/cockpit.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:real",
    "suite": "e2e",
    "domain": "real",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/real/real.test.ts"
    ]
  },
  {
    "id": "test:eval",
    "suite": "e2e",
    "domain": "eval",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/eval/eval.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:eval:v3",
    "suite": "e2e",
    "domain": "eval",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/eval/eval-v3.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:security",
    "suite": "e2e",
    "domain": "security",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/security/security.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:security:v3",
    "suite": "e2e",
    "domain": "security",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/security/w83.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:host:chaos",
    "suite": "e2e",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/agent-host/chaos.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:perf",
    "suite": "e2e",
    "domain": "perf",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/perf/perf.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:perf:v3",
    "suite": "e2e",
    "domain": "perf",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/perf/perf-v3.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:runtime",
    "suite": "unit",
    "domain": "runtime",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/runtime/runtime.test.ts"
    ]
  },
  {
    "id": "gate:g8",
    "suite": "gate",
    "domain": "g8",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/g8-gate.mjs",
    "args": [],
    "defaultGate": false
  },
  {
    "id": "gate:w8",
    "suite": "gate",
    "domain": "w8",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/w8-gate.mjs",
    "args": [],
    "defaultGate": false
  },
  {
    "id": "gate:g3",
    "suite": "gate",
    "domain": "g3",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/g3-gate.mjs",
    "args": [],
    "defaultGate": false
  },
  {
    "id": "gate:g4",
    "suite": "gate",
    "domain": "g4",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/g4-gate.mjs",
    "args": [],
    "defaultGate": false
  },
  {
    "id": "gate:g5",
    "suite": "gate",
    "domain": "g5",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/g5-gate.mjs",
    "args": [],
    "defaultGate": false
  },
  {
    "id": "gate:g6",
    "suite": "gate",
    "domain": "g6",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/g6-gate.mjs",
    "args": [],
    "defaultGate": false
  },
  {
    "id": "gate:g7",
    "suite": "gate",
    "domain": "g7",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/gates/g7-gate.mjs",
    "args": [],
    "defaultGate": false
  },
  {
    "id": "test:settings:v2",
    "suite": "ipc",
    "domain": "settings",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/settings-v2.test.ts"
    ]
  },
  {
    "id": "test:settings:config-v2",
    "suite": "ipc",
    "domain": "settings",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/config-v2.test.ts"
    ]
  },
  {
    "id": "test:parity:decision",
    "suite": "parity",
    "domain": "parity",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/parity/decision-parity.mjs",
    "args": []
  },
  {
    "id": "test:parity:settings",
    "suite": "parity",
    "domain": "settings",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/parity/settings-parity.mjs",
    "args": []
  },
  {
    "id": "test:parity:transcribe",
    "suite": "parity",
    "domain": "subtitle",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/parity/transcribe-prefs-parity.mjs",
    "args": []
  },
  {
    "id": "test:subtitle:export",
    "suite": "unit",
    "domain": "subtitle",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/subtitle/subtitle-export.test.ts"
    ]
  },
  {
    "id": "test:subtitle:translate-layout",
    "suite": "unit",
    "domain": "subtitle",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/subtitle/translate-layout.test.ts"
    ]
  },
  {
    "id": "test:parity:export",
    "suite": "parity",
    "domain": "parity",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/parity/subtitle-export-parity.mjs",
    "args": []
  },
  {
    "id": "test:compose",
    "suite": "unit",
    "domain": "compose",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/subtitle/compose-native.test.ts"
    ]
  },
  {
    "id": "test:voiceprint",
    "suite": "unit",
    "domain": "live",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/voiceprint/voiceprint.test.ts"
    ]
  },
  {
    "id": "test:voiceprint:filter",
    "suite": "e2e",
    "domain": "live",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/voiceprint/filter-decide.test.ts",
      "tools/voiceprint/filter-run.test.ts",
      "tools/voiceprint/filter-real.test.ts",
      "tools/subtitle/voiceprint-chain.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:voiceprint:refilter",
    "suite": "unit",
    "domain": "live",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/voiceprint/refilter-jsonl.test.ts"
    ]
  },
  {
    "id": "test:asr:agent",
    "suite": "unit",
    "domain": "agent",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/subtitle/asr-agent.test.ts"
    ]
  },
  {
    "id": "test:asr:agent:python",
    "suite": "e2e",
    "domain": "agent",
    "kind": "python",
    "cwd": "engine",
    "timeoutMs": 300000,
    "pythonArgs": [
      "-m",
      "unittest",
      "tests.test_asr_agent"
    ],
    "env": {
      "PYTHONUTF8": "1"
    },
    "targetFiles": [
      "engine/tests/test_asr_agent.py"
    ]
  },
  {
    "id": "test:sync:service",
    "suite": "ipc",
    "domain": "sync",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/settings/sync-service.test.ts"
    ]
  },
  {
    "id": "test:sync:calib",
    "suite": "e2e",
    "domain": "calib",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/calib-sync/sync-bridge.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:sync:voiceprint",
    "suite": "e2e",
    "domain": "live",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 300000,
    "files": [
      "tools/voiceprint/vp-bridge.test.ts"
    ],
    "requiresPython": true
  },
  {
    "id": "test:merge:native",
    "suite": "unit",
    "domain": "merge",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/merge/merge-core.test.ts",
      "tools/merge/merge-native.test.ts",
      "tools/merge/merge-preview.test.ts"
    ]
  },
  {
    "id": "test:split:native",
    "suite": "unit",
    "domain": "split",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/split/split-core.test.ts",
      "tools/split/split-native.test.ts",
      "tools/split/split-job.test.ts"
    ]
  },
  {
    "id": "test:library:native",
    "suite": "unit",
    "domain": "library",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/library-native/library-core.test.ts",
      "tools/library-native/library-native.test.ts"
    ]
  },
  {
    "id": "test:parity:merge",
    "suite": "parity",
    "domain": "parity",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/parity/merge-parity.mjs",
    "args": []
  },
  {
    "id": "test:parity:split",
    "suite": "parity",
    "domain": "parity",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/parity/split-parity.mjs",
    "args": []
  },
  {
    "id": "test:parity:library",
    "suite": "parity",
    "domain": "library",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/parity/library-parity.mjs",
    "args": []
  },
  {
    "id": "test:parity:compose",
    "suite": "parity",
    "domain": "parity",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/parity/compose-argv-parity.mjs",
    "args": []
  },
  {
    "id": "test:plugins:unit",
    "suite": "unit",
    "domain": "plugins",
    "kind": "tsx-test",
    "cwd": ".",
    "timeoutMs": 120000,
    "files": [
      "tools/plugins/plugin-manifest.test.ts",
      "tools/plugins/plugin-protocol-path.test.ts",
      "tools/plugins/plugin-manager.test.ts",
      "tools/plugins/plugin-plane.test.ts",
      "tools/plugins/feature-registry-core.test.ts"
    ]
  },
  {
    "id": "test:plugins:electron",
    "suite": "e2e",
    "domain": "plugins",
    "kind": "electron",
    "cwd": ".",
    "timeoutMs": 180000,
    "script": "tools/plugins/plugin-hotplug-electron-check.js",
    "args": [],
    "requiresBuild": true,
    "requiresElectron": true
  },
  {
    "id": "gate:new:skills-check",
    "suite": "gate",
    "domain": "gates",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/skills/sync-agent-skills.mjs",
    "args": [
      "--check"
    ],
    "defaultGate": true
  },
  {
    "id": "gate:new:calib-monolith",
    "suite": "gate",
    "domain": "gates",
    "kind": "node-script",
    "cwd": ".",
    "timeoutMs": 120000,
    "script": "tools/maintenance/check-calib-monolith.mjs",
    "args": [],
    "defaultGate": true
  }
])

/** 旧根脚本 → 注册条目 id 列表。 */
export const LEGACY_SCRIPT_MAP = Object.freeze({
  "test:p0": [
    "test:p0"
  ],
  "gate:g1": [
    "gate:g1"
  ],
  "golden:check": [
    "golden:check"
  ],
  "test:calib": [
    "test:calib"
  ],
  "test:subtitle:contract": [
    "test:subtitle:contract"
  ],
  "test:subtitle:batch": [
    "test:subtitle:batch"
  ],
  "test:subtitle:python": [
    "test:subtitle:python"
  ],
  "test:subtitle:electron": [
    "test:subtitle:electron"
  ],
  "test:subtitle:plug": [
    "test:subtitle:plug"
  ],
  "test:subtitle:prefs": [
    "test:subtitle:prefs"
  ],
  "test:smoke": [
    "test:smoke"
  ],
  "test:ui": [
    "test:ui"
  ],
  "test:window:dblclick": [
    "test:window:dblclick"
  ],
  "test:settings": [
    "test:settings"
  ],
  "test:deps": [
    "test:deps"
  ],
  "test:settings:paths": [
    "test:settings:paths"
  ],
  "test:shell:reveal": [
    "test:shell:reveal"
  ],
  "repo:hygiene": [
    "repo:hygiene"
  ],
  "test:settings:discover": [
    "test:settings:discover"
  ],
  "test:ipc": [
    "test:ipc"
  ],
  "test:status-info": [
    "test:status-info"
  ],
  "test:status-info:electron": [
    "test:status-info:electron"
  ],
  "test:home": [
    "test:home"
  ],
  "test:home:electron": [
    "test:home:electron"
  ],
  "test:home:plug": [
    "test:home:plug"
  ],
  "test:blocks:self": [
    "test:blocks:self"
  ],
  "test:blocks:scan": [
    "test:blocks:scan"
  ],
  "test:blocks:positive": [
    "test:blocks:positive"
  ],
  "test:csp": [
    "test:csp"
  ],
  "test:csp:self": [
    "test:csp:self"
  ],
  "test:syntax": [
    "test:syntax"
  ],
  "test:workspace:graph": [
    "test:workspace:graph"
  ],
  "test:settings:python": [
    "test:settings:python"
  ],
  "test:python-cli": [
    "test:python-cli"
  ],
  "test:settings:actions": [
    "test:settings:actions"
  ],
  "test:automation:ops": [
    "test:automation:ops"
  ],
  "test:agent:host": [
    "test:agent:host"
  ],
  "test:host-supervisor": [
    "test:host-supervisor"
  ],
  "test:daemon:supervisor": [
    "test:daemon:supervisor"
  ],
  "test:node:core": [
    "test:node:core"
  ],
  "test:fake:bili": [
    "test:fake:bili"
  ],
  "test:settings:real": [
    "test:settings:real"
  ],
  "test:settings:plug": [
    "test:settings:plug"
  ],
  "test:settings:electron": [
    "test:settings:electron"
  ],
  "test:jobs": [
    "test:jobs"
  ],
  "test:media:unit": [
    "test:media:unit"
  ],
  "test:media:python": [
    "test:media:python"
  ],
  "test:media:electron": [
    "test:media:electron"
  ],
  "test:media:plug": [
    "test:media:plug"
  ],
  "test:editor:python": [
    "test:editor:python"
  ],
  "test:editor:unit": [
    "test:editor:unit"
  ],
  "test:editor:electron": [
    "test:editor:electron"
  ],
  "test:editor:plug": [
    "test:editor:plug"
  ],
  "test:library:python": [
    "test:library:python"
  ],
  "test:pipeline:python": [
    "test:pipeline:python"
  ],
  "test:pipeline:daemon": [
    "test:pipeline:daemon"
  ],
  "test:pipeline:e2e": [
    "test:pipeline:e2e"
  ],
  "test:pipeline:plug": [
    "test:pipeline:plug"
  ],
  "test:pipeline:shots": [
    "test:pipeline:shots"
  ],
  "test:library:contract": [
    "test:library:contract"
  ],
  "test:library:smoke": [
    "test:library:smoke"
  ],
  "test:library:plug": [
    "test:library:plug"
  ],
  "test:library:shots": [
    "test:library:shots"
  ],
  "test:transparent": [
    "test:transparent"
  ],
  "test:live:contract": [
    "test:live:contract"
  ],
  "test:live:python": [
    "test:live:python"
  ],
  "test:live:daemon": [
    "test:live:daemon"
  ],
  "test:live:overlay-store": [
    "test:live:overlay-store"
  ],
  "test:live:electron": [
    "test:live:electron"
  ],
  "test:live:overlay-fit": [
    "test:live:overlay-fit"
  ],
  "test:live:shots": [
    "test:live:shots"
  ],
  "test:live:plug": [
    "test:live:plug"
  ],
  "test:live:fingerprint": [
    "test:live:fingerprint"
  ],
  "test:live:regression": [
    "test:live:regression"
  ],
  "test:host:paths": [
    "test:host:paths"
  ],
  "test:host:stdio": [
    "test:host:stdio"
  ],
  "test:host:electron": [
    "test:host:electron"
  ],
  "test:agent-core": [
    "test:agent-core"
  ],
  "test:agent:gateway": [
    "test:agent:gateway"
  ],
  "test:calib:mcp": [
    "test:calib:mcp"
  ],
  "test:calib:delegate": [
    "test:calib:delegate"
  ],
  "test:calib:rounds": [
    "test:calib:rounds"
  ],
  "test:calib:summary": [
    "test:calib:summary"
  ],
  "test:host:summary": [
    "test:host:summary"
  ],
  "test:calib:schema": [
    "test:calib:schema"
  ],
  "test:wiki:unit": [
    "test:wiki:unit"
  ],
  "test:wiki:security": [
    "test:wiki:security"
  ],
  "test:wiki:parity": [
    "test:wiki:parity"
  ],
  "test:wiki:live": [
    "test:wiki:live"
  ],
  "test:calib:host": [
    "test:calib:host"
  ],
  "test:calib:parity": [
    "test:calib:parity"
  ],
  "test:calib:workflow": [
    "test:calib:workflow"
  ],
  "test:calib:proposer": [
    "test:calib:proposer"
  ],
  "test:host:calib": [
    "test:host:calib"
  ],
  "test:host:lineage": [
    "test:host:lineage"
  ],
  "test:host:calib:electron": [
    "test:host:calib:electron"
  ],
  "test:calib:memory": [
    "test:calib:memory"
  ],
  "test:calib:digest": [
    "test:calib:digest"
  ],
  "test:calib:context": [
    "test:calib:context"
  ],
  "test:calib:learning": [
    "test:calib:learning"
  ],
  "test:calib:promote": [
    "test:calib:promote"
  ],
  "test:host:kb": [
    "test:host:kb"
  ],
  "test:calib:longrun": [
    "test:calib:longrun"
  ],
  "test:calib:usage": [
    "test:calib:usage"
  ],
  "test:calib:optimization": [
    "test:calib:optimization"
  ],
  "test:calib:registry": [
    "test:calib:registry"
  ],
  "test:calib:workflow:memory": [
    "test:calib:workflow:memory"
  ],
  "test:cockpit": [
    "test:cockpit"
  ],
  "test:real": [
    "test:real"
  ],
  "test:eval": [
    "test:eval"
  ],
  "test:eval:v3": [
    "test:eval:v3"
  ],
  "test:security": [
    "test:security"
  ],
  "test:security:v3": [
    "test:security:v3"
  ],
  "test:host:chaos": [
    "test:host:chaos"
  ],
  "test:perf": [
    "test:perf"
  ],
  "test:perf:v3": [
    "test:perf:v3"
  ],
  "test:runtime": [
    "test:runtime"
  ],
  "gate:g8": [
    "gate:g8"
  ],
  "gate:w8": [
    "gate:w8"
  ],
  "gate:g3": [
    "gate:g3"
  ],
  "gate:g4": [
    "gate:g4"
  ],
  "gate:g5": [
    "gate:g5"
  ],
  "gate:g6": [
    "gate:g6"
  ],
  "gate:g7": [
    "gate:g7"
  ],
  "test:settings:v2": [
    "test:settings:v2"
  ],
  "test:settings:config-v2": [
    "test:settings:config-v2"
  ],
  "test:parity:decision": [
    "test:parity:decision"
  ],
  "test:parity:settings": [
    "test:parity:settings"
  ],
  "test:parity:transcribe": [
    "test:parity:transcribe"
  ],
  "test:subtitle:export": [
    "test:subtitle:export"
  ],
  "test:subtitle:translate-layout": [
    "test:subtitle:translate-layout"
  ],
  "test:parity:export": [
    "test:parity:export"
  ],
  "test:compose": [
    "test:compose"
  ],
  "test:voiceprint": [
    "test:voiceprint"
  ],
  "test:voiceprint:filter": [
    "test:voiceprint:filter"
  ],
  "test:voiceprint:refilter": [
    "test:voiceprint:refilter"
  ],
  "test:asr:agent": [
    "test:asr:agent"
  ],
  "test:asr:agent:python": [
    "test:asr:agent:python"
  ],
  "test:sync:service": [
    "test:sync:service"
  ],
  "test:sync:calib": [
    "test:sync:calib"
  ],
  "test:sync:voiceprint": [
    "test:sync:voiceprint"
  ],
  "test:merge:native": [
    "test:merge:native"
  ],
  "test:split:native": [
    "test:split:native"
  ],
  "test:library:native": [
    "test:library:native"
  ],
  "test:parity:merge": [
    "test:parity:merge"
  ],
  "test:parity:split": [
    "test:parity:split"
  ],
  "test:parity:library": [
    "test:parity:library"
  ],
  "test:parity:compose": [
    "test:parity:compose"
  ]
})

/** 已退役的根命令与替代方式。 */
export const RETIRED_SCRIPTS = Object.freeze({
  "typecheck:ts7": "运维命令改为文档中的 node tools/... 直接调用",
  "golden:manifest": "运维命令改为文档中的 node tools/... 直接调用",
  "test:domain": "由 test runner --filter 取代",
  "wiki:roster": "运维命令改为文档中的 node tools/... 直接调用",
  "wiki:knowledge": "运维命令改为文档中的 node tools/... 直接调用",
  "wiki:lyrics": "运维命令改为文档中的 node tools/... 直接调用",
  "wiki:apply": "运维命令改为文档中的 node tools/... 直接调用",
  "eval:calib": "运维命令改为文档中的 node tools/... 直接调用"
})

/** tools/dev-chain.mjs test-domain 的兼容领域别名 → 注册条目 id。 */
export const DOMAIN_ALIASES = Object.freeze({
  "asr:agent": "test:asr:agent",
  "voiceprint:refilter": "test:voiceprint:refilter",
  "calib:workflow": "test:calib:workflow",
  "calib:optimization": "test:calib:optimization",
  "ipc": "test:ipc",
  "security": "test:security",
  "csp": "test:csp"
})
