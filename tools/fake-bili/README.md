<!-- @version 4.22.5 -->

# fake-bili 本机假投稿服务

> **只用于本地演练（W5-E 真跑验证），不会向 B 站发送任何稿件。**
> 服务只监听 `127.0.0.1`，收到 JSON 后回显一张本地收据，不写浏览器 cookie、不碰用户生产数据。

## 启动

```powershell
node tools/fake-bili/server.mjs
```

默认端口 `8791`；用环境变量 `PORT` 覆盖：

```powershell
$env:PORT = "8792"; node tools/fake-bili/server.mjs
```

桌面端自动化动作 `biliFakeSubmit` 默认投递到 `http://127.0.0.1:8791/api/submit`，
可用环境变量 `VT_FAKE_BILI_ENDPOINT` 改成其它地址。

## 接口

### GET /health

健康检查，返回：

```json
{ "ok": true }
```

### POST /api/submit

请求体（AutomationBiliPayload 子集）：

```json
{
  "videoPath": "D:/videos/demo.mp4",
  "title": "演练视频标题",
  "tags": ["剪辑", "字幕"]
}
```

必填字段：`videoPath`、`title`、`tags`（非空数组）。缺字段返回 `400`：

```json
{ "ok": false, "error": "缺少必填字段: title, tags" }
```

成功返回 `200`：

```json
{
  "ok": true,
  "receivedAt": "2026-12-02T08:00:00.000Z",
  "id": "fake-1",
  "received": { "videoPath": "D:/videos/demo.mp4", "title": "演练视频标题", "tags": ["剪辑", "字幕"] }
}
```

## 自测

```powershell
# 一键自测：起临时端口实例，断言 health / 合法投稿 / 缺字段 400 / 错误方法 4xx
node tools/fake-bili/selftest.mjs
```

或手动：

```powershell
# 健康检查
Invoke-RestMethod -Uri http://127.0.0.1:8791/health

# 投稿演练
Invoke-RestMethod -Uri http://127.0.0.1:8791/api/submit -Method Post `
  -ContentType 'application/json' `
  -Body '{"videoPath":"D:/videos/demo.mp4","title":"演练","tags":["demo"]}'
```
