# 贡献指南

感谢你愿意改进 `ctx-compact`。这是一个 Claude Code mod（插件），改动面很小，但有两个必须守住的约束。

## 环境要求

- Claude Code **≥ 2.1.337**（`claude --version` 查看）
- Git

## 本地开发

```bash
git clone https://github.com/Tmaof/claude-ctx-compact.git
cd ctx-compact

# 加载本目录并开 debug 日志
claude --plugin-dir . --debug

# 另开一个终端做官方校验
claude plugin validate .
```

改 `hooks/register.ts` 保存即热重载（`--plugin-dir` 加载的目录会被监听）。

## 提交前必做

```bash
claude plugin validate .
npx -y -p typescript@5.6 tsc -p . --noEmit
```

两条都必须通过（`Validation passed` / 无输出且退出码 0）。

> **顺序有讲究**：`claude plugin validate` 会把官方类型声明生成到 `.claude-plugin/types/`，`tsc -p .` 依赖这个目录。所以先 validate 再 typecheck；新克隆的仓库直接跑 `tsc` 会报找不到 `claude-code` 类型。
>
> `.claude-plugin/types/` 是生成物，已在 `.gitignore` 里排除，不要提交。

## 两条硬约束

### 1. 工具的返回值必须是字符串或内容块数组

插件自有工具（`$.tool.register` 注册的）从 `tool.run` 返回**对象**会被引擎拒绝：

```text
resolved ... with a result that does not match its output shape
```

正确写法：

```ts
return { result: '文本' }   // ✅
return { content: [...] }   // ❌ 会被拒绝
```

### 2. 压缩只能在轮次之间

`$.session.compact()` 在 turn 进行中调用会被拒绝（`compaction here runs inside a turn`）。所有压缩逻辑必须放在 `turn.complete` 钩子里，且先 `await next(e)` 让引擎自己的收尾跑完。

## 代码风格

- 注释用中文，说明**为什么**这么做（尤其是时机、边界、踩过的坑），不要复述代码。
- 不引入运行时依赖；模块运行在没有 DOM、没有 Node 的环境里，一切通过 `$`。
- 保持改动范围最小，一个 PR 只做一件事。

## 提 PR 时请说明

1. **做了什么**：改了哪些文件、核心变更点。
2. **为什么**：对应哪个问题。
3. **怎么验证的**：贴出 `claude plugin validate` 结果；涉及压缩的，说明在什么会话里实测过。
4. **影响范围**：会不会改变已有行为。

## 报告问题

请附上：

- `claude --version` 的输出
- 复现步骤
- `claude --debug` 里相关的日志行（**注意先脱敏**，日志可能包含你的提示词）
