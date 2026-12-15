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
const REFUSE_BELOW_PERCENT = 30

type PendingCompact = { instructions?: string; resume?: boolean }

// 自动续跑的防护：连续自动续跑超过这个次数就停下并提示用户。
// 正常情况下压缩后上下文很小，要跑很久才会再次触发压缩，踩不到上限；
// 这个上限只用于兜住"模型异常地反复压缩 + 续跑"导致的空转烧 token。
//
// 上限取决于用法（长任务想多跑几轮、只想手动控制想彻底关掉），所以允许
// 用环境变量覆盖，而不是写死：
//   CTX_COMPACT_MAX_AUTO_RESUME=20  最多连续续 20 次
//   CTX_COMPACT_MAX_AUTO_RESUME=0   完全关闭自动续跑
//   不设置 / 非法值                 用默认值 10
const DEFAULT_MAX_AUTO_RESUME = 10
const ENV_MAX_AUTO_RESUME = 'CTX_COMPACT_MAX_AUTO_RESUME'

// mod 由宿主在 Node 进程内加载，环境变量就是宿主的环境（含 settings.json 的 env 块）。
// 用 globalThis 取而不是直接引用 process：万一将来运行时收紧了全局，这里回退到
// 默认值即可，不该让整个 hooks 模块在加载期抛 ReferenceError。
type EnvHost = { process?: { env?: Record<string, string | undefined> } }

// 解析上限。非法值（负数、小数、非数字）不猜意图，回退默认值并返回原文，
// 由调用方记一条日志——静默采用一个奇怪的上限比报错更难排查。
const parseMaxAutoResume = (): { value: number; invalidRaw?: string } => {
  const raw = (globalThis as EnvHost).process?.env?.[ENV_MAX_AUTO_RESUME]?.trim()
  if (!raw) return { value: DEFAULT_MAX_AUTO_RESUME }

  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) {
    return { value: DEFAULT_MAX_AUTO_RESUME, invalidRaw: raw }
  }
  return { value: n }
}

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
  // 每次模块加载（含热重载）读一次环境变量，之后本实例内保持一致。
  const { value: maxAutoResume, invalidRaw } = parseMaxAutoResume()

  // 模块级变量只用于“本轮内”传递：模型调用工具置位，turn.complete 消费。
  // 插件热重载会重置它，跨轮也不依赖它，因此不必写进 $.state 契约。
  let pending: PendingCompact | null = null
  // 连续自动续跑的次数。用户在会话里亲自说话（非插件提交）时归零，
  // 所以它衡量的是"没有人插手的情况下模型自己续了多少次"。
  let autoResumeCount = 0

  on('session.start', async ($, e, next) => {
    // 环境变量写错时明确告知，否则用户会以为配置生效了。
    if (invalidRaw !== undefined) {
      $.ui.log(
        `${PLUGIN}: 环境变量 ${ENV_MAX_AUTO_RESUME}="${invalidRaw}" 不是非负整数，` +
          `已回退默认值 ${DEFAULT_MAX_AUTO_RESUME}。`,
      )
    }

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
          resume: {
            type: 'boolean',
            description:
              '压缩完成后自动提交一句“继续”，让流程接下去跑，不需要用户再输入。' +
              '任务还没做完（压完还要接着干）时默认开启；' +
              '用户只是让你压缩、或任务已经结束时传 false。',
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
    // 用户亲自说话就把"连续自动续跑"计数归零：
    // 插件自己 submit 的提示词带 origin.kind === 'plugin'，不算用户插手。
    const origin = (e as { origin?: { kind?: string } }).origin
    if (origin?.kind !== 'plugin') autoResumeCount = 0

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
    // 默认开启自动续跑：压缩的目的通常是"腾出空间接着干"，
    // 让用户再敲一句"继续"是多余的一步。显式传 false 才关。
    const resume = args.resume !== false
    pending = { instructions, resume }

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

    // 续跑文本。压缩成功才填，填了就在压缩的 try/catch 之外提交——
    // 提交失败属于"续跑失败"，不该显示成"压缩失败"，两件事要分开报。
    let resumeText: string | undefined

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

        // 环境变量配成 0 表示显式关闭自动续跑，连上限提示都不必给。
        // 这是配置预期行为，不是异常。
        if (job.resume && maxAutoResume > 0) {
          if (autoResumeCount >= maxAutoResume) {
            $.ui.toast(
              `${PLUGIN}: 已连续自动续跑 ${maxAutoResume} 次，停止续跑，等你确认。`,
            )
            autoResumeCount = 0
          } else {
            autoResumeCount += 1
            resumeText =
              `（ctx-compact 自动续跑 · 第 ${autoResumeCount} 次）上下文已压缩${change}。` +
              `请接着完成先前的任务：先按摘要核对任务目标、已定决策、关键文件路径与未完成项，再继续执行。` +
              `如果任务其实已经完成，直接说明并停止，不要为了续跑而做多余的事。`
          }
        }
      }
    } catch (err) {
      // 压缩失败不吞掉：告诉用户原因，模型下一轮会重新看到占用再决定。
      const reason = err instanceof Error ? err.message : String(err)
      $.ui.log(`${PLUGIN}: 压缩失败：${reason}`)
      $.ui.toast(`${PLUGIN}: 压缩失败：${reason}`)
    } finally {
      $.ui.status(undefined)
    }

    // 自动续跑：提交一句提示词，引擎排队后在会话空闲时开新一轮。
    //
    // 两个刻意的选择：
    //   1. 不 await。turn.complete 本身是收尾链路的一环，而 submit 默认要等
    //      "会话空闲"——空闲要等本钩子返回，await 会把两边互相等死。
    //      fire-and-forget 让钩子立刻收尾，提示词由宿主排队。
    //   2. 失败单独 toast（附"请手动说继续"），不混进压缩失败。
    if (resumeText) {
      void $.prompt.submit({
        // 以用户口吻呈现，模型读起来像"用户说继续"而不是插件噪声
        asUser: true,
        text: resumeText,
      }).then(
        () => $.ui.toast(`${PLUGIN}: 已提交自动续跑`),
        err => {
          const reason = err instanceof Error ? err.message : String(err)
          $.ui.toast(`${PLUGIN}: 自动续跑提交失败：${reason}（说一句"继续"即可）`)
        },
      )
    }

    return done
  })
}
