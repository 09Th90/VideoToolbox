
# status / info 只读测试

`npm run test:status-info`

- 自动发现同级 Python 工程（可用 `VT_PYTHON_ROOT` 覆盖）。
- 只运行 `status --json`（不追加 `--ping`）和 `info <fixture_bi.srt> --json`。
- 断言：status 20 个注册功能（19/20 在位；workbench 的旧 Qt 后端已归档）、连续两次一致；fixture 142 cue、连续两次一致；文件与 `ai_config.json` SHA256 前后不变。
- 失败路径：文件不存在（`文件不存在`）与不支持的 `.md`（`无法识别的文件类型：md`），各跑两次并比较错误信封。
- 设置 `PYTHONDONTWRITEBYTECODE=1`，不写 Python 工程，不调用 settings / 模型 / ASR。

测试只使用只读命令；如果未来新增写操作，应另建隔离测试，不要扩展本文件。
