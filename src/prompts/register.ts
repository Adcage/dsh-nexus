/**
 * The scoped Nexus persona contribution, including GUI preset selection.
 *
 * The GUI can rebind an already-created blank Agent to Nexus without emitting
 * `agent/created` again. Prompt assembly also precedes `agent/pre-step`, so that
 * edge is too late to initialize its first persona. Use the native scoped
 * `system-prompt/assemble` waterfall: await the exact Agent's durable snapshot,
 * then replace only the named deployment persona-prefix section. Its original
 * position, every other section, contexts, variables and tool schemas survive.
 * `interpolate: false` preserves literal user text. Native complete-prompt
 * handling still wins after this presentation waterfall.
 *
 * Scope filtering is supplied by DSH, not by a session id or a global preset
 * guess. Switching away removes this listener from that Agent's assembly view,
 * so no agent-local persona registration can leak into the next preset.
 *
 * @module dsh-nexus/prompts/register
 */

import type { Context } from '@deepseek-ai/cordis'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import type { PromptSessions } from './sessions.ts'

/**
 * Register the persona within the native Nexus generation or exact Agent scope.
 * @param ctx - scope whose Agents receive the contribution.
 * @param sessions - exact-Agent prompt snapshots, owned by the host runtime.
 * @returns an idempotent disposer for both lifecycle and assembly listeners.
 */
export function registerPromptSections(ctx: Context, sessions: PromptSessions): () => void {
  // Preserve eager initialization for Agents created directly inside Nexus.
  const onCreated = ctx.on('agent/created', async ({ agent }) => {
    await sessions.initialize(agent)
    return undefined
  })
  const onAssemble = ctx.on('system-prompt/assemble', async (_presentation, context, next) => {
    const agent = context.agent
    if (agent === undefined) return next()
    await sessions.initialize(agent)
    const presentation = await next()
    return {
      ...presentation,
      sections: presentation.sections.map((section) => section.name === PERSONA_PREFIX_SECTION
        ? { ...section, text: sessions.peek(agent).text, interpolate: false }
        : section),
    }
  })
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    onCreated()
    onAssemble()
  }
}
