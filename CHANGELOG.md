# Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

## [0.4.0] - 2026-12-15

### Changed

- 压缩拒绝门槛从 **50%** 下调到 **30%**：占用 ≥30% 即可请求压缩，`force: true` 仍可越过门槛。
- 自动续跑上限默认值从 **3 次** 提高到 **10 次**；仍可用 `CTX_COMPACT_MAX_AUTO_RESUME` 覆盖（`0` 关闭）。
- 同步更新中英文 README 与全局 `CLAUDE.md` 的阈值说明。

## [0.3.1] - 2026-12-11

### Changed

- README 顶部图标改用 Markdown 图片语法，目录树不再写出图片文件名——官方插件目录的预提交清单把「插件内图片路径写在代码块里」标为 Held for a reviewer，改后可免去人工挂起。

## [0.3.0] - 2026-12-11

### Added

- `MAX_AUTO_RESUME` 可用环境变量 `CTX_COMPACT_MAX_AUTO_RESUME` 覆盖：正整数为连续续跑上限，`0` 表示完全关闭自动续跑，未设置或非法值回退默认的 3 次。
- 环境变量值非法（负数、小数、非数字）时回退默认值并写日志，不静默采用异常上限。

## [0.2.0] - 2026-12-11

### Added

- **压缩后自动续跑**：压缩成功后通过 `$.prompt.submit()` 自动提交一句「接着完成先前的任务」，会话空闲时自动开启新一轮，不需要用户再输入。
- `compact_context` 新增 `resume` 参数，默认开启；传 `false` 可关闭（一次性压缩 / 任务已结束时）。
- 连续自动续跑 3 次后自动停止并 toast 提示；用户亲自发言时计数归零。
- 续跑提交成功 / 失败分别 toast，失败提示用户手动说「继续」。

### Changed

- 续跑提交移出压缩的 `try/catch`：提交失败不再被误报为「压缩失败」。
- 续跑改为 fire-and-forget（不再 `await`），避免 `turn.complete` 等待「会话空闲」而互相阻塞。

### Documentation

- 中英文 README 增加「自动续跑」章节、`resume` 参数说明与 `MAX_AUTO_RESUME` 防护。
- 补充已知限制：开发时热重载发生在轮次边界，会拆掉正在 `await` 压缩的旧模块实例，导致续跑提交丢失（压缩本身仍完成）。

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

[Unreleased]: https://github.com/Tmaof/claude-ctx-compact/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/Tmaof/claude-ctx-compact/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/Tmaof/claude-ctx-compact/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/Tmaof/claude-ctx-compact/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Tmaof/claude-ctx-compact/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Tmaof/claude-ctx-compact/releases/tag/v0.1.0
