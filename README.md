<div align="center">

<img src="assets/icon.png" width="120" alt="ctx-compact">

# ctx-compact

**让 Claude Code 自己看到上下文占用，并自己决定何时压缩。**

[English](README.en.md) · 简体中文

[![version](https://img.shields.io/badge/version-0.3.0-blue)](CHANGELOG.md)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-%E2%89%A52.1.337-8A2BE2)](https://claude.com/claude-code)

</div>

---

## 为什么需要它

Claude Code 默认把两件事留给了人：

- **模型看不见**上下文用了多少——`/context` 是给人看的命令，不是模型能调用的工具。
- **模型不能压缩**——`/compact` 也是内置命令，不在 Skill 可调用范围内。

结果是：上下文快满时，模型自己不知道，也不会主动说"我该压缩了"；只能靠你盯着 `/context` 手动敲 `/compact`。

`ctx-compact` 用 Claude Code 的 **mod（插件运行时）API** 补上这两个缺口，把判断权交还给模型。

## 特性

| 能力 | 实现 |
|---|---|
| **模型看得见用量** | 每轮在你的提示词后附加一段**你看不到、模型看得到**的 `[ctx] …` 行 |
| **模型能查明细** | 注册 `context_usage` 工具，返回已用 / 窗口 / 百分比 / 剩余 |
| **模型能自己压缩** | 注册 `compact_context` 工具，调用后排队，在本轮结束时由宿主执行 |
| **压缩后自动续跑** | 压缩成功后自动提交一句「继续」，流程自己接下去，你不用再输入 |
| **与 `/compact` 同源** | 走 `$.session.compact()`，与内置命令是同一套摘要逻辑 |
| **不破坏缓存** | 注入落在提示词末尾，不会让更早的 prompt cache 前缀失效 |

## 安装

### 方式一：从 GitHub 安装（推荐）

在 Claude Code 会话里执行：

```text
/plugin install ctx-compact --marketplace Tmaof/claude-ctx-compact
```

按提示选作用域（`user` 为所有项目生效）。装完即用，无需重启。

### 方式二：临时加载本地目录

```bash
git clone https://github.com/Tmaof/claude-ctx-compact.git
claude --plugin-dir /path/to/ctx-compact
```

只对这一次启动的会话生效，不改任何配置。适合试用或开发。

### 方式三：每个会话自动加载

在 `~/.claude/settings.json` 的 `env` 里加一项：

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "/path/to/ctx-compact"
  }
}
```

之后新开的交互式会话都会加载，并且**热重载**——改代码保存即生效。多个目录用系统路径分隔符连接（macOS / Linux 是 `:`，Windows 是 `;`）。

## 工作原理

```text
 你提交提示词
      │
      ▼
┌─────────────────────────────────────────────┐
│ prompt.submit 钩子                           │
│   在提示词末尾追加（用户不可见）：            │
│   [ctx] 上下文 98.3k/1000k (10%)。…          │
└─────────────────────────────────────────────┘
      │
      ▼
 模型读到用量 ──► 判断需要压缩？
      │                 │
      │ 否              │ 是
      ▼                 ▼
   正常回答      compact_context 工具
                        │
                        ▼
                  「已排队，本轮结束执行」
                        │
                        ▼
┌─────────────────────────────────────────────┐
│ turn.complete 钩子                           │
│   $.session.compact({ instructions })        │
│   → 模型写摘要 → 摘要替换历史                 │
└─────────────────────────────────────────────┘
      │
      ▼
 压缩成功且未关闭 resume
      │
      ▼
┌─────────────────────────────────────────────┐
│ $.prompt.submit({ text: "接着完成…" })        │
│   → 会话空闲后自动开新一轮，不需要你输入       │
└─────────────────────────────────────────────┘
```

### 为什么不在调用瞬间就压缩

引擎只允许**轮次之间**压缩。turn 进行中调用 `$.session.compact()` 会被拒绝，并报
`compaction here runs inside a turn`。

所以工具只负责「表达意图 + 带上要保留的内容」，真正执行推迟到 `turn.complete`。

### 阈值

- 占用 **低于 50%** 时拒绝压缩请求（返回原因，不报错），避免为了保险把有用历史压掉。模型确有必要可传 `force: true`。
- **高于 50%** 由模型自己判断。工具描述里建议 ≥85%，或长任务告一段落时压缩。

## 使用

装好之后你什么都不用做：

- **模型侧**：每轮都会读到 `[ctx] 上下文 98.3k/1000k (10%)。…`，可以调 `context_usage` 看明细，或调 `compact_context` 请求压缩。
- **用户侧**：压缩发生在当轮结束后，你会看到一条 toast：

  ```text
  ctx-compact: 已压缩上下文（123.4k → 15.2k）
  ```

  被拒绝或失败也会 toast 原因。

想手动触发一次，直接对模型说「调用 compact_context 压缩」即可。

### 压缩后自动续跑

压缩的目的通常是「腾出空间接着干」，所以压缩成功后会**自动提交一句提示词**，让流程自己接下去，你不需要再敲「继续」：

```text
ctx-compact: 已压缩上下文（123.4k → 15.2k）
ctx-compact: 已提交自动续跑
```

提交的那句话以你的口吻出现（`asUser: true`），内容形如：

> （ctx-compact 自动续跑 · 第 1 次）上下文已压缩（123.4k → 15.2k）。请接着完成先前的任务：先按摘要核对任务目标、已定决策、关键文件路径与未完成项，再继续执行。如果任务其实已经完成，直接说明并停止，不要为了续跑而做多余的事。

`compact_context` 的 `resume` 参数控制这个行为，**默认开启**：

| 场景 | 传什么 |
|---|---|
| 长任务中途压缩，压完还要接着干 | 不传（默认 `true`） |
| 你只是让它压缩一次、任务已经结束 | `resume: false` |
| 压缩失败或被跳过 | 不会续跑（只有压缩成功才提交） |

**防护**：

- 连续自动续跑 **3 次**（期间你没有亲自发言）后自动停下并 toast 提示，避免模型反复「压缩 → 续跑」空转烧 token。
- 你亲自说一句话，这个计数就归零。
- 提交是 `fire-and-forget`：`turn.complete` 不等它，所以不会出现「钩子等空闲、空闲等钩子」的互相等待。

#### 调整续跑上限

上限可以用环境变量覆盖，不用改代码：

| 值 | 行为 |
|---|---|
| 不设置 / 非法值 | 默认 **3** 次 |
| 正整数 `N` | 最多连续自动续跑 `N` 次 |
| `0` | **完全关闭**自动续跑（压缩照常，只是不再自动开新一轮） |

```bash
# 临时生效：启动 Claude Code 前在该 shell 里设置
export CTX_COMPACT_MAX_AUTO_RESUME=5
```

```json
// 长期生效：写进 ~/.claude/settings.json 的 env 块，所有会话继承
{
  "env": {
    "CTX_COMPACT_MAX_AUTO_RESUME": "5"
  }
}
```

写成负数、小数或非数字时不会生效：回退默认值 3，并在日志里记一条说明（`ctx-compact: 环境变量 … 不是非负整数，已回退默认值 3。`）。

## 模型能看到什么

| 信息 | 模型可见 | 说明 |
|---|---|---|
| 每轮注入的 `[ctx] …` | ✅ | `prompt.submit` 的 context 块，实测会出现在模型上下文里 |
| 两个工具的 `description` | ✅ | 工具 schema 加载后可见（含何时用、保留什么、阈值） |
| `searchHint` / `whenToUse` | ✅ | 工具被放进 ToolSearch 时，加载 schema 前就能看到的两行说明 |
| `plugin.json` 的 `description` | ❌ | 只给 `/plugin` 列表和 marketplace 用；引擎注入给模型的服务器说明固定为 `Tools registered by the <name> plugin through $.tool.register.`，mod 改不了 |

所以「让模型知道插件作用」靠的是**每轮那行注入 + 工具描述**，不是插件清单里的 description。

## 排障

按顺序查：

1. **插件是否加载**：`/plugin` 里能看到 `ctx-compact`；或启动时加 `--debug` 看加载日志。
2. **工具是否注册**：`/mcp` 里应出现 `context_usage`、`compact_context`。没有则是 `session.start` 里的注册失败，看 debug 日志里的报错。
3. **注入是否生效**：新开一轮问模型「刚才注入的 ctx 那一行写了什么」。复述不出说明没注入。
4. **压缩是否执行**：轮次结束后看 toast。

> 若提示「压缩失败：a turn is running」，说明 `turn.complete` 的时机语义在新版本里变了，应改为在 `session.state` 变 idle 后压缩。

## 已知限制

- **headless 会话不支持压缩**：`claude -p`（以及 SDK 宿主）里调用 `$.session.compact` 会被拒绝，报
  `not available in a headless (-p / SDK) session yet`。本插件按交互式终端会话设计；在 `-p` 里工具仍可查询用量，但压缩请求会失败并 toast 原因。
- **headless 会话收不到每轮注入**：`claude -p` / SDK 里，`prompt.submit` 的 context 块不会进入用户消息（transcript 里就是裸的提示词）。实测 `context_usage` 工具可用、返回 `上下文 31.5k / 1000.0k (3%)`，但模型看不到每轮那行 `[ctx]`。
- `$.session.compact` 目前只出现在官方 mods 类型声明里，公开的 mods 文档页未列出。**升级 Claude Code 后接口可能变化**，升级后请重跑 `claude plugin validate` 与一次真实压缩。
- 压缩必然丢细节：`instructions` 写得不具体时，摘要可能丢掉关键决策。重要结论建议先落盘再压缩。
- 每轮注入的那行会作为历史累积（约 40 tokens/轮），长会话下可忽略，但并非零成本。
- 插件热重载会重置「已排队」状态（模块变量）。不过排队到执行只跨一个轮次，实际很难踩到。
- **开发时热重载会打断续跑**：如果改完插件代码保存，重载会在**轮次边界**生效；此时正好在 `await $.session.compact()` 的旧模块实例会被拆掉——压缩本身仍会完成（引擎侧已经开始），但压缩之后的 `$.prompt.submit` 不会执行。正常安装使用（不边跑边改插件）不会遇到。
- 自动续跑只是「提交一句提示词」，不是绕过轮次：如果任务确实已经做完，模型会按提示停下，不会为了续跑而多做事情。
- 模型窗口大小由引擎按模型识别；未知模型可能是假定值，百分比仅供参考，必要时用 `CLAUDE_CODE_MAX_CONTEXT_TOKENS` 校正。

## 兼容性

| 项 | 版本 |
|---|---|
| Claude Code | ≥ 2.1.337（实测 2.1.341） |
| 会话类型 | 交互式终端 / desktop / VS Code |
| 操作系统 | 与 Claude Code 一致（插件本身无平台依赖） |

## 开发

```bash
git clone https://github.com/Tmaof/claude-ctx-compact.git
cd ctx-compact

# 官方校验：清单 + 钩子模块 + 类型
claude plugin validate .

# 本地调试：加载本目录并开 debug 日志
claude --plugin-dir . --debug
```

目录结构：

```text
.claude-plugin/
  plugin.json       # 插件清单
  marketplace.json  # 让 /plugin install 可用
assets/icon.png     # 图标
hooks/
  hooks.json        # 声明 hooks 模块
  register.ts       # 全部逻辑
```

提交前请跑一遍 `claude plugin validate .`，详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可

[MIT](LICENSE) © 2026 maofu
