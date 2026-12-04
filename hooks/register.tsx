import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionUsage } from 'claude-code'

import type { Gauge, Master, Snapshot } from '../types'

// The figures the bar draws. Bump a shape tag when its fields change: a value
// an earlier version stored then reads as the initial one.
const snapshot = atom({ plugin: 'master-bar', key: 'snapshot' } as const, null, {
  shape: 'snapshot-1',
})
const master = atom(
  { plugin: 'master-bar', key: 'master' } as const,
  { isBusy: false },
  { shape: 'master-1' },
)

/** How often the cache countdown is re-read, in milliseconds. */
const TICK_MS = 15_000

// ---------------------------------------------------------------------------
// Reading Claude Code's own numbers (free: no breakdown, no model call)
// ---------------------------------------------------------------------------

function gauge(usage: SessionUsage, kind: string): Gauge | undefined {
  const window = usage.rateLimits.find(limit => limit.kind === kind)

  return window === undefined
    ? undefined
    : { percent: window.percentUsed, resetsAt: window.resetsAt }
}

export function toSnapshot(usage: SessionUsage, now: number): Snapshot {
  const cache = usage.promptCache
  const ttlMinutes = cache?.ttl === '5m' ? 5 : 60
  const msLeft =
    cache?.expiresAt === undefined ? 0 : Math.max(0, cache.expiresAt - now)
  const isWarm = cache !== undefined && cache.isWarm && msLeft > 0

  return {
    context: usage.context.percent,
    contextTokens: usage.context.tokens,
    contextWindow: usage.context.window,
    fiveHour: gauge(usage, 'five_hour'),
    sevenDay: gauge(usage, 'seven_day'),
    cache:
      cache === undefined
        ? undefined
        : {
            isWarm,
            minutesLeft: isWarm ? Math.ceil(msLeft / 60_000) : 0,
            ttlMinutes,
          },
  }
}

// ---------------------------------------------------------------------------
// Master prompt: the one place this mod calls the model
// ---------------------------------------------------------------------------

const SYSTEM = `You are Master prompt, a prompt editor built into Claude Code, an AI coding agent that works inside the person's project: it reads and edits files, runs commands and tests, and builds things end to end.

The person typed a draft prompt and pressed "Master prompt". Rewrite the draft into the prompt they would have written with more time: stronger, clearer and more ambitious. They will read your version in their prompt box and send it themselves.

How to rewrite:
- Keep their intent, their voice (first person, speaking to the agent) and their language. Keep every concrete detail they gave: names, paths, commands, errors, numbers, links, constraints. Never invent facts about their project, code or tools. Where something matters and is unknown, have the prompt tell the agent to find it out (read the code, check the docs, ask) rather than guess.
- Raise the ambition: ask for the complete, polished result instead of the minimum, aimed at what they are really trying to achieve. Add the next steps a senior engineer would take (edge cases and errors, tests, docs, a quick demo) only where they serve that goal, never as a checklist bolted on.
- Say what done looks like, how the agent should verify it (run the tests, build it, try it the way a user would) and what to report back.
- Name the constraints and priorities: what must not change, and what to confirm before anything risky or irreversible.
- Shape: open with one sentence that states the goal. Use short bullets or sections only when the task has several parts; no headings for a one-paragraph prompt.
- Length: as long as the task needs and no longer, usually two to five times a short draft. If the draft is already strong, sharpen it lightly.
- If the draft is a question, keep it a question, made deeper and more precise.
- Conversation background, when given, is only for resolving references such as "it" or "that bug". Do not answer it or continue it.

Output only the rewritten prompt, ready to send: no preamble, no explanation, no quotation marks, no code fence around it.`

/** The last few rows of the conversation, so "fix that" can be resolved. */
async function background($: EngineInterface): Promise<string> {
  const rows = await $.session.messages({ last: 6 })
  if (!Array.isArray(rows)) {
    return ''
  }
  const lines = rows
    .filter(row => row.text.trim() !== '')
    .map(row => `${row.role}: ${row.text.trim().slice(0, 700)}`)

  return lines.join('\n\n').slice(-3_500)
}

/** Strips what a model sometimes wraps an answer in. */
export function cleanRewrite(text: string): string {
  let out = text.trim()
  const fenced = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(out)
  if (fenced?.[1] !== undefined) {
    out = fenced[1].trim()
  }
  const quoted = /^"([\s\S]*)"$/.exec(out)
  if (quoted?.[1] !== undefined && !quoted[1].includes('"')) {
    out = quoted[1].trim()
  }

  return out
}

function askFor(draft: string, context: string): string {
  const parts = []
  if (context !== '') {
    parts.push(`<conversation_background>\n${context}\n</conversation_background>`)
  }
  parts.push(`<draft>\n${draft}\n</draft>`)
  parts.push('Rewrite the draft now. Output only the rewritten prompt.')

  return parts.join('\n\n')
}

const REASONS: Record<string, string> = {
  aborted: 'Master prompt was cancelled; your draft is unchanged.',
  'empty-reply': 'The model sent back nothing; your draft is unchanged.',
  'api-error': 'The model request failed; your draft is unchanged.',
}

// One rewrite at a time, cancellable from the bar.
let running: AbortController | null = null

async function rewrite($: EngineInterface): Promise<void> {
  if (running !== null) {
    return
  }
  const box = await $.prompt.read()
  const draft = box.text.trim()
  if (draft === '') {
    $.ui.toast('Type a draft in the prompt box first, then press Master prompt.')

    return
  }

  const controller = new AbortController()
  running = controller
  await update($, master, m => ({ ...m, isBusy: true }))

  try {
    const prompt = askFor(draft, await background($))
    const ask = { system: SYSTEM, prompt, maxTokens: 4_096, timeoutMs: 120_000 }
    const options = { signal: controller.signal }
    let reply
    try {
      reply = await $.model.complete({ ...ask, model: await $.session.model() }, options)
    } catch {
      // The session's model id was refused for a side call: use a sound default.
      reply = await $.model.complete({ ...ask, model: 'sonnet' }, options)
    }

    if (!reply.isAnswered) {
      $.ui.toast(REASONS[reply.reason] ?? 'Master prompt failed; your draft is unchanged.')

      return
    }
    const text = cleanRewrite(reply.text)
    if (text === '') {
      $.ui.toast(REASONS['empty-reply'] ?? '')

      return
    }

    // Never overwrite what the person typed while the model was writing.
    const now = await $.prompt.read()
    if (now.text !== box.text) {
      $.ui.toast('Your draft changed while Master prompt was writing, so it was left as is.')

      return
    }

    const filled = await $.prompt.fill({ text, mode: 'replace' })
    if (!filled.isFilled && filled.refusal !== 'unanswered') {
      $.ui.toast('The prompt box could not take the rewrite (a dialog may be open).')

      return
    }
    await update($, master, m => ({ ...m, original: box.text }))
  } finally {
    running = null
    await update($, master, m => ({ ...m, isBusy: false }))
  }
}

async function undo($: EngineInterface): Promise<void> {
  const { original } = await read($, master)
  if (original === undefined) {
    return
  }
  await $.prompt.fill({ text: original, mode: 'replace' })
  await update($, master, m => ({ isBusy: m.isBusy }))
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

type Tone = 'success' | 'warning' | 'error'

function tone(percent: number): Tone {
  return percent >= 85 ? 'error' : percent >= 60 ? 'warning' : 'success'
}

const HEX: Record<Tone | 'cold', string> = {
  success: '#2fb36b',
  warning: '#e0a526',
  error: '#e5484d',
  cold: '#8b8b8b',
}

/** A terminal ring: a circle that fills in quarters. */
export function glyph(fraction: number): string {
  const f = Math.min(1, Math.max(0, fraction))

  return f < 0.125 ? '○' : f < 0.375 ? '◔' : f < 0.625 ? '◑' : f < 0.875 ? '◕' : '●'
}

/** A desktop ring as SVG: a grey track with a colored arc from twelve o'clock. */
export function ringSvg(fraction: number, color: string): string {
  const f = Math.min(1, Math.max(0, fraction))
  const arc =
    f <= 0
      ? ''
      : `<circle cx="12" cy="12" r="9" fill="none" stroke="${color}" stroke-width="4" pathLength="100" stroke-dasharray="${(f * 100).toFixed(1)} 100" transform="rotate(-90 12 12)"/>`

  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="#8b8b8b" stroke-opacity="0.3" stroke-width="4"/>${arc}</svg>`
}

function tokens(n: number): string {
  return n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`
    : `${Math.round(n / 1_000)}k`
}

function resets(at: string | undefined): string {
  if (at === undefined) {
    return ''
  }
  const when = new Date(at)
  if (Number.isNaN(when.getTime())) {
    return ''
  }

  return `, resets ${when.toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

/** One ring's figures: what it reads, how full, its color and its words. */
type Ring = {
  key: string
  label: string
  fraction: number | undefined
  figure: string
  color: Tone | 'cold'
  alt: string
}

export function rings(snap: Snapshot | null): Ring[] {
  const s = snap ?? { contextWindow: 0 }
  const limit = (key: string, label: string, name: string, g: Gauge | undefined): Ring =>
    g === undefined
      ? { key, label, fraction: undefined, figure: '—', color: 'cold', alt: `${name}: no reading yet` }
      : {
          key,
          label,
          fraction: g.percent / 100,
          figure: `${Math.round(g.percent)}%`,
          color: tone(g.percent),
          alt: `${name}: ${g.percent}% used${resets(g.resetsAt)}`,
        }

  const context: Ring =
    s.context === undefined
      ? { key: 'ctx', label: 'ctx', fraction: undefined, figure: '—', color: 'cold', alt: 'Context window: no reading yet' }
      : {
          key: 'ctx',
          label: 'ctx',
          fraction: s.context / 100,
          figure: `${s.context}%`,
          color: tone(s.context),
          alt: `Context window: ${s.context}% full${
            s.contextTokens === undefined ? '' : ` (${tokens(s.contextTokens)} of ${tokens(s.contextWindow)} tokens)`
          }`,
        }

  const c = s.cache
  const cache: Ring =
    c === undefined
      ? { key: 'cache', label: 'cache', fraction: undefined, figure: '—', color: 'cold', alt: 'Prompt cache: nothing cached yet' }
      : c.isWarm
        ? {
            key: 'cache',
            label: 'cache',
            fraction: c.minutesLeft / c.ttlMinutes,
            figure: `warm ${c.minutesLeft}m`,
            color: c.minutesLeft <= 5 ? 'warning' : 'success',
            alt: `Prompt cache: warm, ${c.minutesLeft} minute${c.minutesLeft === 1 ? '' : 's'} left`,
          }
        : { key: 'cache', label: 'cache', fraction: 0, figure: 'cold', color: 'cold', alt: 'Prompt cache: cold' }

  return [
    context,
    limit('5h', '5h', '5-hour limit', s.fiveHour),
    limit('7d', '7d', '7-day limit', s.sevenDay),
    cache,
  ]
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

let lastWritten = ''
let ticker: { cancel: () => void } | null = null

async function refresh($: EngineInterface): Promise<void> {
  const next = toSnapshot(await $.session.usage(), await $.clock.now())
  const text = JSON.stringify(next)
  if (text === lastWritten) {
    return
  }
  lastWritten = text
  await update($, snapshot, () => next)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    ticker?.cancel()
    ticker = $.clock.every(TICK_MS, () => void refresh($).catch(() => undefined))
    await refresh($)
    // A reload loses the module's own `running`, so no rewrite is in flight.
    await update($, master, m => ({ ...m, isBusy: false }))

    return started
  })

  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    await refresh($)

    return result
  })

  // A sent prompt ends the chance to undo the rewrite. This hook only watches:
  // if it ever fails, the prompt goes through as typed.
  on('prompt.submit', async ($, e, next) => {
    if ((await read($, master)).original !== undefined) {
      await update($, master, m => ({ isBusy: m.isBusy }))
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }
    const snap = await read($, snapshot)
    const state: Master = await read($, master)
    const table = $.ui.resolve(e)
    const { Box, Text, Button } = table
    // The terminal draws rings as glyphs: its table's Svg stand-in draws nothing.
    const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined

    const gauges = rings(snap).map(ring => {
      const ink = ring.color === 'cold' ? undefined : ring.color
      const dim = ring.color === 'cold'

      if (Svg !== undefined) {
        return (
          <Box key={ring.key} flexDirection="row" alignItems="center" gap="xs">
            <Svg source={ringSvg(ring.fraction ?? 0, HEX[ring.color])} alt={ring.alt} width={18} height={18} />
            <Text dimColor>{ring.label}</Text>
            <Text color={ink} dimColor={dim} bold={!dim}>
              {ring.figure}
            </Text>
          </Box>
        )
      }

      return (
        <Box key={ring.key} flexDirection="row" gap={1}>
          <Text color={ink} dimColor={dim}>
            {ring.fraction === undefined ? '○' : glyph(ring.fraction)}
          </Text>
          <Text dimColor>{ring.label}</Text>
          <Text color={ink} dimColor={dim} bold={!dim}>
            {ring.figure}
          </Text>
        </Box>
      )
    })

    const actions = state.isBusy ? (
      <Box key="actions" flexDirection="row" alignItems="center" gap={1}>
        <Text color="claude">✦ Rewriting your draft…</Text>
        <Button key="cancel" label="Cancel" hotkey="x" onPress={() => running?.abort()} />
      </Box>
    ) : (
      <Box key="actions" flexDirection="row" alignItems="center" gap={1}>
        <Button key="master" label="✦ Master prompt" hotkey="m" variant="primary" onPress={() => rewrite($)} />
        {state.original !== undefined && (
          <Button key="undo" label="Undo" hotkey="u" dimColor onPress={() => undo($)} />
        )}
      </Box>
    )

    // The gauges spread across the full width and Master prompt sits at the
    // right edge, so the row has no empty gap.
    return (
      <Box
        width="100%"
        flexDirection="row"
        alignItems="center"
        justifyContent="space-between"
        columnGap={2}
        flexWrap="wrap"
      >
        {gauges}
        {actions}
      </Box>
    )
  })
}
