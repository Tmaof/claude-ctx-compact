<div align="center">

![ctx-compact](assets/icon.png)

# ctx-compact

**Let Claude Code see its own context usage — and decide for itself when to compact.**

English · [简体中文](README.md)

[![version](https://img.shields.io/badge/version-0.4.0-blue)](CHANGELOG.md)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-%E2%89%A52.1.337-8A2BE2)](https://claude.com/claude-code)

</div>

---

## Why

Claude Code leaves two things to the human:

- **The model can't see** how much context it has used — `/context` is a command for you, not a tool the model can call.
- **The model can't compact** — `/compact` is a built-in command, outside the reach of the Skill tool.

The result: as context fills up, the model doesn't know, and can't tell you "I should compact". You have to watch `/context` and type `/compact` yourself.

`ctx-compact` fills both gaps using Claude Code's **mod (plugin runtime) API**, handing the judgement back to the model.

## Features

| Capability | How |
|---|---|
| **Model sees usage** | A `[ctx] …` line is appended after your prompt each turn — **invisible to you, visible to the model** |
| **Model can query** | Registers a `context_usage` tool: used tokens, window size, percentage, remaining |
| **Model can compact** | Registers a `compact_context` tool; the request is queued and executed by the host at the end of the turn |
| **Auto-resume after compaction** | After a successful compaction it submits a "continue" prompt, so the work carries on without you typing anything |
| **Same engine as `/compact`** | Calls `$.session.compact()` — the same summarisation logic as the built-in command |
| **Cache friendly** | The injected line lands at the end of the prompt, so earlier prompt-cache prefixes stay intact |

## Install

### Option 1: From GitHub (recommended)

Inside a Claude Code session:

```text
/plugin install ctx-compact --marketplace Tmaof/claude-ctx-compact
```

Pick a scope when prompted (`user` makes it available in every project). No restart needed.

### Option 2: Load a local folder for one session

```bash
git clone https://github.com/Tmaof/claude-ctx-compact.git
claude --plugin-dir /path/to/ctx-compact
```

Applies to that session only, changes no config. Good for trying it out or development.

### Option 3: Load in every session

Add an entry to the `env` block of `~/.claude/settings.json`:

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "/path/to/ctx-compact"
  }
}
```

Every new interactive session loads it, and **hot-reloads** on save. Separate multiple directories with your platform's path separator (`:` on macOS / Linux, `;` on Windows).

## How it works

```text
 You submit a prompt
      │
      ▼
┌─────────────────────────────────────────────┐
│ prompt.submit hook                          │
│   appends (invisible to you):              │
│   [ctx] context 98.3k/1000k (10%). …       │
└─────────────────────────────────────────────┘
      │
      ▼
 model reads usage ──► compact needed?
      │                    │
      │ no                 │ yes
      ▼                    ▼
  normal reply     compact_context tool
                          │
                          ▼
                   "queued for end of turn"
                          │
                          ▼
┌─────────────────────────────────────────────┐
│ turn.complete hook                          │
│   $.session.compact({ instructions })       │
│   → model writes summary → replaces history │
└─────────────────────────────────────────────┘
      │
      ▼
 compaction succeeded and resume is on
      │
      ▼
┌─────────────────────────────────────────────┐
│ $.prompt.submit({ text: "carry on…" })      │
│   → a new turn starts when idle             │
└─────────────────────────────────────────────┘
```

### Why not compact the moment it's called

The engine only allows compaction **between turns**. Calling `$.session.compact()` mid-turn is rejected with
`compaction here runs inside a turn`.

So the tool only expresses intent (plus what must be preserved); execution is deferred to `turn.complete`.

### Threshold

- Below **30%**, the request is refused (with a reason, not an error) to avoid compacting away useful history "just in case". The model can pass `force: true` when it really needs to.
- Above **30%**, the model decides. The tool description suggests ≥85%, or when a long task reaches a natural break.

## Usage

Nothing to do after installing:

- **Model side**: every turn it reads `[ctx] context 98.3k/1000k (10%). …`, and can call `context_usage` for detail or `compact_context` to request compaction.
- **Your side**: compaction happens after the turn ends, and you'll see a toast:

  ```text
  ctx-compact: context compacted (123.4k → 15.2k)
  ```

  Refusals and failures toast their reason too.

To trigger it manually, just tell the model "call compact_context to compact".

### Auto-resume after compaction

Compaction usually means "free up room and keep going", so after a successful compaction the plugin **submits a prompt of its own** and the work continues — you don't have to type "continue":

```text
ctx-compact: context compacted (123.4k → 15.2k)
ctx-compact: auto-resume submitted
```

The submitted text is shown in your voice (`asUser: true`) and looks like:

> (ctx-compact auto-resume #1) Context compacted (123.4k → 15.2k). Please carry on with the previous task: first check the summary for the goal, decisions made, key file paths and remaining work, then continue. If the task is actually finished, just say so and stop — don't do extra work just to keep going.

The `resume` parameter of `compact_context` controls it, and it is **on by default**:

| Situation | Pass |
|---|---|
| Compacting mid-task, more work to do afterwards | nothing (defaults to `true`) |
| You only asked for a one-off compaction and the task is done | `resume: false` |
| Compaction failed or was skipped | no resume (only a successful compaction submits) |

**Guards**:

- After **10 consecutive** auto-resumes with no message from you, it stops and toasts instead of looping, so a model stuck in "compact → resume → compact" can't burn tokens indefinitely.
- Any message from you resets that counter.
- The submit is fire-and-forget: `turn.complete` does not await it, so there is no "hook waits for idle while idle waits for the hook" deadlock.

#### Tuning the resume limit

The limit can be overridden with an environment variable — no code changes:

| Value | Behaviour |
|---|---|
| unset / invalid | defaults to **10** |
| positive integer `N` | at most `N` consecutive auto-resumes |
| `0` | **disables** auto-resume entirely (compaction still runs, no new turn is started) |

```bash
# For one shell: set it before starting Claude Code
export CTX_COMPACT_MAX_AUTO_RESUME=5
```

```json
// Persist for every session: add to the env block of ~/.claude/settings.json
{
  "env": {
    "CTX_COMPACT_MAX_AUTO_RESUME": "5"
  }
}
```

A negative number, a fraction or a non-number does not take effect: it falls back to 3 and writes a line to the log (`ctx-compact: environment variable … is not a non-negative integer, fell back to 3.`).

## What the model can see

| Information | Visible to model | Notes |
|---|---|---|
| The per-turn `[ctx] …` line | ✅ | The `prompt.submit` context block; confirmed to reach the model |
| Both tools' `description` | ✅ | Visible once the tool schema loads (when to use, what to keep, threshold) |
| `searchHint` / `whenToUse` | ✅ | Shown before the schema loads, when the tool sits in ToolSearch |
| `plugin.json`'s `description` | ❌ | Only used by the `/plugin` list and marketplaces; the server description the engine injects is fixed as `Tools registered by the <name> plugin through $.tool.register.` and a mod cannot change it |

So "the model knows what this plugin does" comes from **the per-turn line plus the tool descriptions**, not the manifest description.

## Troubleshooting

Check in order:

1. **Is the plugin loaded?** `ctx-compact` should appear in `/plugin`; or start with `--debug` and read the load log.
2. **Are the tools registered?** `context_usage` and `compact_context` should appear in `/mcp`. If not, registration in `session.start` failed — check the debug log.
3. **Is injection working?** New turn, ask the model "what did that ctx line say?". If it can't repeat it, nothing was injected.
4. **Did compaction run?** Watch for the toast after the turn ends.

> If you see "compaction failed: a turn is running", the timing semantics of `turn.complete` changed in a newer version — switch to compacting once `session.state` goes idle.

## Known limitations

- **No compaction in headless sessions**: `claude -p` (and SDK hosts) reject `$.session.compact` with
  `not available in a headless (-p / SDK) session yet`. This plugin targets interactive terminal sessions; in `-p` the usage tools still work, but a compaction request fails and toasts the reason.
- **No per-turn injection in headless sessions**: in `claude -p` / SDK, the `prompt.submit` context block never reaches the user message (the transcript holds the bare prompt). Verified: the `context_usage` tool works and returns `context 31.5k / 1000.0k (3%)`, but the model never sees the `[ctx]` line.
- `$.session.compact` currently appears only in the official mods type declarations, not the public mods docs. **The interface may change across Claude Code upgrades** — re-run `claude plugin validate` and one real compaction after upgrading.
- Compaction necessarily loses detail: if `instructions` are vague, the summary may drop key decisions. Write important conclusions to disk first.
- The injected line accumulates in history (~40 tokens/turn). Negligible in long sessions, but not free.
- Hot-reloading the plugin resets the "queued" state (a module variable). The queue only spans one turn boundary, so this is very unlikely to matter.
- **Hot reload during development can cut off the resume**: when you save plugin code, the reload lands on a **turn boundary**. That is exactly where the old module instance is sitting inside `await $.session.compact()` — the compaction itself still completes (the engine side has already started), but the `$.prompt.submit` after it never runs. Normal use (not editing the plugin while it runs) won't hit this.
- Auto-resume only submits a prompt; it does not bypass turns. If the task really is finished, the model follows the instruction and stops rather than doing busywork.
- The model's window size is detected by the engine; unknown models may get an assumed value. Treat the percentage as advisory and use `CLAUDE_CODE_MAX_CONTEXT_TOKENS` to correct it if needed.

## Compatibility

| Item | Version |
|---|---|
| Claude Code | ≥ 2.1.337 (tested on 2.1.341) |
| Session type | Interactive terminal / desktop / VS Code |
| OS | Same as Claude Code (the plugin itself is platform-independent) |

## Development

```bash
git clone https://github.com/Tmaof/claude-ctx-compact.git
cd ctx-compact

# Official validation: manifest + hooks module + types
claude plugin validate .

# Local debugging: load this folder with debug logging
claude --plugin-dir . --debug
```

Layout:

```text
.claude-plugin/
  plugin.json       # plugin manifest
  marketplace.json  # makes /plugin install work
assets/             # icon (the image at the top of this README)
hooks/
  hooks.json        # declares the hooks module
  register.ts       # all the logic
```

Run `claude plugin validate .` before committing — see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © 2026 maofu
