# Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

## [0.1.0] - 2026-12-10

首个可用版本。

### Added

- 每轮在用户提示词后注入 `[ctx] …` 上下文用量行（用户不可见、模型可见）。
- `context_usage` 工具：返回已用 tokens、窗口大小、百分比与剩余量。
- `compact_context` 工具：排队压缩请求，在 `turn.complete` 时调用 `$.session.compact()` 执行。
- 低于 50% 时拒绝压缩请求，可用 `force: true` 越过。
- 压缩成功 / 跳过 / 失败时通过 toast 反馈，失败同时写入日志。
- 中文 / 英文双语文档、marketplace 清单、图标与 CI 校验。

### Known Issues

- headless（`claude -p` / SDK）会话不支持 `$.session.compact`，压缩请求会被拒绝。
- headless 会话收不到每轮 `[ctx]` 注入（`prompt.submit` 的 context 块不进用户消息），但 `context_usage` 工具可用。
- `$.session.compact` 尚未出现在公开的 mods 文档页，升级 Claude Code 后可能需要适配。

[Unreleased]: https://github.com/Tmaof/claude-ctx-compact/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Tmaof/claude-ctx-compact/releases/tag/v0.1.0
