<!-- @version 4.26.0 -->

# 实时字幕声纹过滤（2026-12-11）

## 1. 这是什么

实时字幕新增的**可选**声纹过滤：只让与目标声纹相似的整句进入 ASR / 翻译 / 字幕，
其他说话人的句子不写入悬浮窗、字幕表和 SRT。

- **默认关闭**，是纯新增选项；
- 只影响下一次“开始”，不改变当前正在输出的字幕；
- 只过滤字幕，**不改变系统声音**，不做音频分离、静音或回放路由；
- 不做说话人分离和角色自动识别；声纹只判断“像不像某个已录入模板”。

## 2. 前置条件

1. 先到「语音转录 → 主播声纹」录入目标角色的干净声音，并起一个能看懂的名字。
   模板保存在 `data/voiceprint/`，实时页只读取，不重复录入。
2. 声纹模型必须存在：
   `tools/asr_model/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx`。
   缺失时到「语音转录 → 主播声纹」点「下载模型」，或执行
   `tools/download_open_source_deps.py --only speaker-model`。
3. 没有模板 / 模型 / 目标名称时，开始会直接报错，不会静默放行所有人。

## 3. 页面操作

1. 打开「实时字幕」；
2. 在「声纹过滤」卡选择「目标声纹」；
3. 打开「只保留目标声纹」开关；
4. 点「开始」。

运行中不能切换目标；需要先「停止」，再改选择并重新开始。当前字幕不会被追溯删除。

## 4. 判定口径

配置在 `data/live_config.json` 的 `voiceprint` 段：

```json
"voiceprint": {
  "enabled": false,
  "name": "",
  "review_policy": "balanced",
  "min_speech_ms": 400,
  "review_min_s": 0.8,
  "skip_interim": true,
  "on_error": "drop"
}
```

- 阈值来自目标模板的校准值（`resolve_thresholds`）；模板没有校准值时回落
  `threshold=0.55`、`low=0.45`。
- `score >= threshold`：保留；
- `low <= score < threshold`：进入 `review`；
- `score < low`：丢弃。
- `review_policy`：
  - `strict`：`review` 一律丢弃；
  - `balanced`（默认）：`review` 且片段不短于 `review_min_s` 才保留；
  - `recall`：`review` 保留。
- `skip_interim=true`：开启声纹后不显示预识别。原因是 interim 用下一 seq 的快照，
  若终版被判定为非目标，现有输出没有“撤回 interim”的语义，错误半句会永久留在
  悬浮窗里；只出终版是正确性优先。
- `on_error="drop"`：声纹推理异常时丢弃该段并计数，不把不确定段放进来。

## 5. 状态与错误

运行状态里的 `voiceprint` 统计包含：

- `seen / kept / dropped / review_kept / errors`；
- `threshold / low / source`；
- `last_score / last_state / last_ms`；
- `ready / model_present`。

启动失败会返回错误码 `voiceprint-unavailable`，页面显示具体原因（未选目标、
模板不存在、模型缺失、阈值非法等），并保持停止态。

## 6. 已知限制

- 游戏 BGM、音效、多人重叠会拉低相似度；平衡策略可能漏掉目标角色的短句，
  也可能保留少量边界长句。可在 JSON 里切 `strict` / `recall`。
- 目标角色的极短语气词可能被丢弃；`min_speech_ms` / `review_min_s` 可调。
- 声纹不能自动知道“今汐 / 长离”等角色名；必须先录入该角色的声音并命名。
- 不是音频分离：其他人的声音仍然可听见。
- 运行中的 Python 进程不会热加载源码；修改后需停止并重启实时字幕。React 页面改动
  需要重新构建桌面端。

## 7. 验收（需允许启动程序后执行）

1. 关闭声纹：行为与之前一致，悬浮窗仍是双语两行。
2. 启用目标声纹：同时含目标和其他说话人的 WAV，只出现目标句。
3. 非目标 WAV：不产出字幕。
4. 缺模型 / 缺模板 / 未选名称：开始时报错，不进入运行态。
5. 开启后不出现 interim 半句。
6. 重启后 `voiceprint.enabled/name` 保持，且不影响未开启时的字幕。
