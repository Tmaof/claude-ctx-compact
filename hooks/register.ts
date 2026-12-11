import type { Register } from 'claude-code'

// ---------------------------------------------------------------------------
// 这个 mod 解决什么问题
//
// 模型自己看不到“上下文用了多少”，也没有任何工具能直接触发 /compact
// （内置命令不属于 Skill 工具可调用范围）。所以这里绕一圈，把两件事补上：
//
//   1. 让模型“知道”：每次用户提交提示词时，在提示词之后附一段用户看不到的
//      context（prompt.submit 的 context 块），写明当前占用。它落在提示词末尾，
//      不会破坏更早的 prompt cache 前缀。
//   2. 让模型“能做”：注册两个工具，context_usage 查明细，compact_context 表达
//      “我要压缩”。模型表达后先排队，等本轮结束（turn.complete）再由宿主调用
//      $.session.compact()——它与 /compact 是同一套逻辑（先让模型写摘要，再用
//      摘要替换历史），只是发起人从“人”变成“模型自己”。
//
// 不在 turn 中途直接压缩：引擎只允许在轮次之间压缩，turn 中调用会被拒绝。
// ---------------------------------------------------------------------------

const PLUGIN = 'ctx-compact'

// 工具对模型暴露时的全名：mcp__<plugin>__<tool>
const TOOL_USAGE = `mcp__${PLUGIN}__context_usage`
const TOOL_COMPACT = `mcp__${PLUGIN}__compact_context`

// 低于这个百分比时拒绝压缩请求。只拦“为了保险而清空有用历史”的低收益压缩，
// 不代替模型判断；模型确有必要可以带 force: true 越过。
const REFUSE_BELOW_PERCENT = 50

type PendingCompact = { instructions?: string }

// 只依赖 $.session.usage 的结构，方便在多个 hook 里复用而不写 any
type UsageDollar = {
  session: {
    usage: () => Promise<{
      context: { tokens?: number; window: number; percent?: number }
    }>
  }
}

type Usage = {
  tokens: number
  window: number
  percent: number
  remaining: number
}

const fmt = (n: number): string =>
  n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n))

const readUsage = async (dollar: UsageDollar): Promise<Usage> => {
  const { context } = await dollar.session.usage()
  const tokens = context.tokens ?? 0
  const window = context.window ?? 0
  const percent = context.percent ?? (window > 0 ? (tokens * 100) / window : 0)
  return { tokens, window, percent, remaining: Math.max(0, window - tokens) }
}

export const register: Register = on => {
  // 模块级变量只用于“本轮内”传递：模型调用工具置位，turn.complete 消费。
  // 插件热重载会重置它，跨轮也不依赖它，因此不必写进 $.state 契约。
  let pending: PendingCompact | null = null

  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'context_usage',
      description:
        '查看当前会话上下文窗口的占用：已用 tokens、窗口大小、百分比、剩余量。' +
        '需要判断“是否该压缩上下文”时调用；日常对话无须调用。',
      inputSchema: { type: 'object', properties: {} },
      // 不延后加载：让模型每轮都能看到它，schema 是稳定的，会进 prompt cache。
      isDeferred: false,
      isReadOnly: true,
      // 若引擎仍把它放进 ToolSearch，这两行是模型在加载 schema 前能看到的描述
      searchHint: 'context window usage / token 占用',
      whenToUse: '需要判断上下文是否快满、或想查看剩余 token 时。',
    })

    await $.tool.register({
      name: 'compact_context',
      description:
        '请求在本轮结束后压缩上下文（与 /compact 同一套逻辑，由宿主执行）。' +
        `仅当上下文占用高（建议 ≥85%）、或长任务告一段落而后续仍需大量操作时调用；` +
        `占用低于 ${REFUSE_BELOW_PERCENT}% 会被拒绝，除非传 force: true。` +
        '压缩会丢失细节：务必在 instructions 里写明必须保留的内容——任务目标、已定决策、' +
        '走过的死路、未完成项、关键文件路径。关键结论也可以先写进文件再压缩。',
      inputSchema: {
        type: 'object',
        properties: {
          instructions: {
            type: 'string',
            description: '给摘要器的指令：要保留或强调什么。越具体越好。',
          },
          force: {
            type: 'boolean',
            description: `占用低于 ${REFUSE_BELOW_PERCENT}% 时仍要压缩，置 true。`,
          },
        },
      },
      isDeferred: false,
      searchHint: 'compact context / 压缩上下文释放空间',
      whenToUse:
        '上下文接近上限，或长任务告一段落而后续仍需大量操作时，由模型主动请求压缩。',
      title: '请求压缩上下文',
    })

    return next(e)
  })

  // 每轮把占用附在用户提示词之后：模型看得到，用户看不到。
  // 跳过斜杠命令与引擎生成的隐藏提示（isMeta），避免污染命令输出与后台轮次。
  on('prompt.submit', async ($, e, next) => {
    if (e.command || e.isMeta) return next(e)

    const { tokens, window, percent } = await readUsage($)
    if (!tokens) return next(e)

    const line =
      `[ctx] 上下文 ${fmt(tokens)}/${fmt(window)} (${percent.toFixed(0)}%)。` +
      `查明细→${TOOL_USAGE}；决定压缩→${TOOL_COMPACT}（带 instructions）。`

    return next({ ...e, context: [...(e.context ?? []), line] })
  }).catch(($, e, next) => next(e))

  on('tool.run', { tool: TOOL_USAGE }, async $ => {
    const u = await readUsage($)
    // 插件自有工具的返回值要符合引擎默认输出形状（字符串 / 内容块数组），
    // 返回对象会被拒绝并报 "does not match its output shape"。
    return {
      result:
        `上下文 ${fmt(u.tokens)} / ${fmt(u.window)} (${u.percent.toFixed(0)}%)，` +
        `剩余约 ${fmt(u.remaining)} tokens。`,
    }
  }).catch(() => ({ deny: `${PLUGIN}: 读取上下文用量失败。` }))

  on('tool.run', { tool: TOOL_COMPACT }, async ($, e) => {
    const u = await readUsage($)
    const args = e as unknown as Record<string, unknown>
    const force = args.force === true

    if (!force && u.percent < REFUSE_BELOW_PERCENT) {
      return {
        result:
          `未压缩：当前 ${u.percent.toFixed(0)}%，低于 ${REFUSE_BELOW_PERCENT}% 门槛，` +
          `压缩收益很低。确有需要可带 force: true。`,
      }
    }

    const instructions =
      typeof args.instructions === 'string' ? args.instructions : undefined
    pending = { instructions }

    return {
      result:
        `已排队：本轮结束后压缩（当前 ${u.percent.toFixed(0)}%）。` +
        `本轮收尾前仍有时间把关键结论写进文件或放进 instructions。`,
    }
  }).catch(() => ({ deny: `${PLUGIN}: 排队压缩失败。` }))

  // 轮次结束才真正压缩：这是引擎允许压缩的时机（turn 中调用会被拒绝）。
  // 先 await next(e) 让引擎自己的收尾跑完，再发起压缩。
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (!pending) return done

    const job = pending
    pending = null

    // 压缩要几十秒，状态栏给个进度，避免用户以为卡住
    $.ui.status(`${PLUGIN}: 压缩中…`)
    try {
      const res = await $.session.compact({ instructions: job.instructions })
      if ('skip' in res && res.skip) {
        $.ui.toast(`${PLUGIN}: 压缩被跳过：${res.skip}`)
      } else {
        const before = 'tokensBefore' in res ? res.tokensBefore : undefined
        const after = 'tokensAfter' in res ? res.tokensAfter : undefined
        const change =
          before !== undefined && after !== undefined
            ? `（${fmt(before)} → ${fmt(after)}）`
            : ''
        $.ui.toast(`${PLUGIN}: 已压缩上下文${change}`)
      }
    } catch (err) {
      // 压缩失败不吞掉：告诉用户原因，模型下一轮会重新看到占用再决定。
      const reason = err instanceof Error ? err.message : String(err)
      $.ui.log(`${PLUGIN}: 压缩失败：${reason}`)
      $.ui.toast(`${PLUGIN}: 压缩失败：${reason}`)
    } finally {
      $.ui.status(undefined)
    }

    return done
  })
}
