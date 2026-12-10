<!-- @version 4.22.5 -->

# 功能积木模板（_template）

这是一块可整目录拔插的页面积木的最小骨架。复制本目录即可开始新页面。

## 三步接入

1. 把 `_template` 复制成 `features/<id>`（`id` 用小写字母、数字和连字符，例如 `library`）。
2. 编辑 `feature.json`：`id` 必须与目录名完全一致，再改 `title` / `nav` / `order` / `icon`。
3. 在 `page.tsx` 里写页面，默认导出 React 组件即可；不需要改 `App.tsx`。

构建时 `src/renderer/src/app/feature-registry.ts` 会用 `import.meta.glob` 扫描
`features/*/feature.json` 与 `features/*/page.tsx`，自动注册并生成导航。
目录名以 `_` 或 `.` 开头会被忽略，所以模板本身不会出现在应用里。

## 页面契约

`page.tsx` 默认导出的组件统一接收三个口子：

```ts
interface FeaturePageProps {
  active: boolean          // 当前页是否激活；非激活页仍保持挂载
  api: SubtitleApi         // preload 白名单，经本积木 api.ts 再包一层
  config: FeatureConfigApi // values / ready / error / save
  events: FeatureEventsApi // onLog / onProgress / on / emit
}
```

- 页面不直接读 `window.api`，统一走 `api.ts`。
- 不新增全局 `app` 对象；需要跨积木通信时用 `events.emit` / `events.on`。
- 不要 import 兄弟积木（`features/<别的 id>`），公共能力放 `src/renderer/src/ui` 或 `lib`。
- 单页超过 600 行时拆分到 `components/`。

## feature.json 字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 唯一标识，必须等于目录名；与旧页面 id 冲突时积木优先 |
| `title` | 是 | 页面标题，也是导航文字默认值 |
| `nav` | 是 | `false` 隐藏导航；或 `{ show, section: "top" \| "bottom", label }` |
| `order` | 是 | 导航排序，越小越靠前；旧页面占 10–60 |
| `icon` | 是 | `ui/Icon.tsx` 中的图标名 |
| `services` | 是 | 依赖的服务 id 数组，如 `["library.scan"]`，没有则 `[]` |
| `settings` | 是 | 读取的配置键数组，如 `["dirs.download"]`，没有则 `[]` |
| `ui.entry` | 是 | 页面入口，文件名固定 `page.tsx`（默认 `./page.tsx`，可放子目录） |

完整约束见 `contracts/feature.schema.json`。

## 停用与移除

- 临时停用：目录改名加 `_` 前缀（如 `_library.off`），重启后导航少一项，其余页面不受影响。
- 正式移除：直接删除整个目录。旧页面若仍登记在 `src/renderer/src/app/legacy-pages.tsx`，
  会以原 id 自动补位；积木接管后应同步删掉旧登记，避免双份实现。
