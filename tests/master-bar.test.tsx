import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionUsage } from 'claude-code'

// The test environment has a timer; the hooks' type library names none.
declare const setTimeout: (fn: () => void, ms: number) => unknown

const T0 = Date.UTC(2026, 11, 4, 12, 0, 0)
const MINUTE = 60_000

const BAND = {
  plugin: 'master-bar',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 110,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const USAGE: SessionUsage = {
  startedAt: T0,
  context: { tokens: 84_000, window: 200_000, percent: 42 },
  rateLimits: [
    { kind: 'five_hour', percentUsed: 63.5, resetsAt: '2026-12-04T15:00:00Z' },
    { kind: 'seven_day', percentUsed: 91 },
  ],
  // The last request was 13 minutes ago, so a one-hour cache has 47 left.
  promptCache: { isWarm: true, expiresAt: T0 + 47 * MINUTE, ttl: '1h' },
}

/** Stands for the engine beneath the mod: its usage figures and a session. */
async function boot($: Engine, on: On, usage: SessionUsage) {
  const clock = mock.clock(on, { now: T0 })
  let modelCalls = 0
  on('session.usage', () => ({ value: usage }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('model.complete', () => {
    modelCalls += 1

    return { value: { isAnswered: false, reason: 'empty-reply', usage: ZERO } }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  return { clock, modelCalls: () => modelCalls }
}

const ZERO = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}

test('the bar shows context, 5h, 7d and a warm cache, on terminal and desktop', async ($, on) => {
  const world = await boot($, on, USAGE)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect((await ui.find({ type: 'Text', text: '42%' }))?.props.color).toBe('success')
    expect((await ui.find({ type: 'Text', text: '64%' }))?.props.color).toBe('warning')
    expect((await ui.find({ type: 'Text', text: '91%' }))?.props.color).toBe('error')
    expect(await ui.find({ type: 'Text', text: 'warm 47m' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'master' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'undo' })).toBeUndefined()

    if (surface === 'desktop') {
      const svgs = await ui.findAll({ type: 'Svg' })
      expect(svgs).toHaveLength(4)
      expect(svgs[0]?.props.alt).toBe('Context window: 42% full (84k of 200k tokens)')
      expect(svgs[2]?.props.alt).toBe('7-day limit: 91% used')
    } else {
      expect(await ui.find({ type: 'Text', text: '◑' })).toBeDefined() // 42%
      expect(await ui.find({ type: 'Text', text: '●' })).toBeDefined() // 91%
    }
    await ui.unmount()
  }

  // Drawing and refreshing the bar never calls the model.
  expect(world.modelCalls()).toBe(0)
})

test('the cache counts down, then goes cold, with no model calls', async ($, on) => {
  const world = await boot($, on, USAGE)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  await world.clock.advance(20 * MINUTE)
  expect(await ui.find({ type: 'Text', text: 'warm 27m' })).toBeDefined()

  await world.clock.advance(23 * MINUTE)
  expect((await ui.find({ type: 'Text', text: 'warm 4m' }))?.props.color).toBe('warning')

  await world.clock.advance(5 * MINUTE)
  expect(await ui.find({ type: 'Text', text: 'cold' })).toBeDefined()
  expect(world.modelCalls()).toBe(0)
  await ui.unmount()
})

test('before the first response the bar shows dashes, and off a subscription no limits', async ($, on) => {
  await boot($, on, { startedAt: T0, context: { window: 200_000 }, rateLimits: [] })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.findAll({ type: 'Text', text: '—' })).toHaveLength(4)
    await ui.unmount()
  }
})

/** Stands for the prompt box and the model for a Master prompt press. */
function promptWorld(on: On, drafts: string[], reply: string) {
  const filled: string[] = []
  const asked: { system: string; prompt: string; model: string }[] = []
  const toasts: string[] = []
  let reads = 0
  on('prompt.read', () => {
    const text = drafts[Math.min(reads, drafts.length - 1)] ?? ''
    reads += 1

    return { value: { text, cursor: text.length } }
  })
  on('prompt.fill', (_, e) => {
    filled.push(e.text)

    return { isFilled: true }
  })
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'the login page crashes on submit', toolUses: [] },
      { role: 'assistant', text: 'Found it: a null user in auth.ts.', toolUses: [] },
    ],
  }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('model.complete', (_, e) => {
    asked.push({ system: e.system ?? '', prompt: e.prompt, model: e.model })

    return { value: { isAnswered: true, text: reply, usage: ZERO, model: e.model } }
  })

  return { filled, asked, toasts }
}

test('Master prompt rewrites the draft into the box, and Undo puts it back', async ($, on) => {
  on('session.usage', () => ({ value: USAGE }))
  const world = promptWorld(on, ['fix that bug'], '```\nFix the crash on the login page.\n```')

  for (const surface of ['terminal', 'desktop'] as const) {
    world.filled.length = 0
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'master' })

    expect(world.filled).toEqual(['Fix the crash on the login page.'])
    const ask = world.asked.at(-1)
    expect(ask?.model).toBe('claude-opus-5-5')
    expect(ask?.system).toContain('Master prompt')
    expect(ask?.prompt).toContain('<draft>\nfix that bug\n</draft>')
    expect(ask?.prompt).toContain('the login page crashes on submit')

    await ui.press({ key: 'undo' })
    expect(world.filled).toEqual(['Fix the crash on the login page.', 'fix that bug'])
    expect(await ui.find({ type: 'Button', key: 'undo' })).toBeUndefined()
    await ui.unmount()
  }
})

test('Master prompt leaves an empty box alone and makes no model call', async ($, on) => {
  on('session.usage', () => ({ value: USAGE }))
  const world = promptWorld(on, ['   '], 'unused')
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  await ui.press({ key: 'master' })
  expect(world.asked).toHaveLength(0)
  expect(world.filled).toHaveLength(0)
  expect(world.toasts[0]).toContain('Type a draft')
  await ui.unmount()
})

test('Master prompt never overwrites a draft the person kept typing', async ($, on) => {
  on('session.usage', () => ({ value: USAGE }))
  const world = promptWorld(on, ['add tests', 'add tests for auth'], 'Write thorough tests.')
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'master' })
  expect(world.asked).toHaveLength(1)
  expect(world.filled).toHaveLength(0)
  expect(world.toasts[0]).toContain('changed while Master prompt was writing')
  expect(await ui.find({ type: 'Button', key: 'undo' })).toBeUndefined()
  await ui.unmount()
})

test('Cancel stops a rewrite that is still running', async ($, on) => {
  on('session.usage', () => ({ value: USAGE }))
  const filled: string[] = []
  const toasts: string[] = []
  on('prompt.read', () => ({ value: { text: 'slow draft', cursor: 10 } }))
  on('prompt.fill', (_, e) => (filled.push(e.text), { isFilled: true }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.messages', () => ({ value: [] }))
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  // A model that answers only once its signal aborts, as a cut request does.
  on('model.complete', (_, e, next) =>
    new Promise(resolve => {
      next.signal.addEventListener('abort', () =>
        resolve({ value: { isAnswered: false, reason: 'aborted', usage: ZERO } }),
      )
    }),
  )
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  const pressing = ui.press({ key: 'master' })
  for (let i = 0; i < 50 && (await ui.find({ type: 'Button', key: 'cancel' })) === undefined; i++) {
    await new Promise<void>(resolve => setTimeout(resolve, 10))
  }
  expect(await ui.find({ type: 'Text', text: /Rewriting/ })).toBeDefined()
  await ui.press({ key: 'cancel' })
  await pressing

  expect(filled).toHaveLength(0)
  expect(toasts[0]).toContain('cancelled')
  expect(await ui.find({ type: 'Button', key: 'master' })).toBeDefined()
  await ui.unmount()
})

test('sending the prompt clears Undo', async ($, on) => {
  on('session.usage', () => ({ value: USAGE }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  promptWorld(on, ['draft'], 'A better draft.')
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  await ui.press({ key: 'master' })
  expect(await ui.find({ type: 'Button', key: 'undo' })).toBeDefined()
  await $.prompt.submit({ text: 'A better draft.', wait: true, origin: { kind: 'composer' } })
  expect(await ui.find({ type: 'Button', key: 'undo' })).toBeUndefined()
  await ui.unmount()
})
