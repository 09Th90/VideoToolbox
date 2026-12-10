<!-- @version 4.22.5 -->

# home 导航与拔插测试

```powershell
npm run test:home            # 静态契约：7/6 导航、默认页、服务声明、快捷入口实现
npm run test:home:electron   # 构建后跑真实 Electron：7 导航 / 6 快捷 / 9 卡 / 4 分段
npm run test:home:plug       # 临时副本三态拔插：7 -> 6 -> 7，finally 恢复
```

## 文件

- `home-contract.test.ts`：只读 `feature.json`、`legacy-pages.tsx`、home 页面/组件源码，不构建。
- `home-electron-check.js`：Electron 检查器，使用临时 `userData` 与假 Python CLI；`HOME_ROOT` / `HOME_EXPECT_HOME` 可覆盖。
- `home-plug-test.mjs`：复制工程到临时目录，移动副本的 `features/home`，三态各 build + check 一次；真实工程不移动。

## 契约

- home `order=5`、`default=true`、`nav.label=首页`，导航排在「视频处理」之前。
- `feature.json.services` 声明 `status.get` / `info.probe` / `dialog.pickMedia`，与 `api.ts` 的 `HOME_SERVICE_ROUTES` 一一对应。
- 快捷入口只用 `shell.listPages()` + `shell.navigate(id)`，过滤 `showInNav` 且排除 home 自身；不硬编码兄弟页面 id。
- home 移出后：导航 6、无 `#page-home`、无 `.home-launch`、默认 `#page-download`、其余 6 页可用。
- 设置页始终 9 卡 / 2 密码框；字幕页始终 4 个 `.seg-item`。

## 注意

`test:home:plug` 要求 `features/home/feature.json` 在位；缺少时脚本直接失败，避免把「没有首页」当成拔插成功。若其他任务正在移动源工程目录，请等文件稳定后重跑。
