/**
 * Inbox-insertion observations shared by the shell notice tests.
 *
 * A notice is one message, but a host may report the same message more than
 * once: 0.2.3 restores claimed input after a failed request (these notification
 * tests may have no model route), emitting `agent/inbox/inserted` again for the
 * same message identity. Counting raw
 * events would therefore count one delivery twice, so every observer here keys
 * by message identity and records each message once.
 * @module dsh-nexus/test/support/notices
 */

import type { Context } from '@deepseek-ai/cordis'
import type { UserMessage } from '@deepseek-ai/dsh-session'

/**
 * Record each message inserted into an inbox once, in arrival order.
 * @param ctx - the context whose dispatched events are observed.
 * @param record - maps an inserted message to the value the test keeps.
 * @param into - the collection the recorded values are appended to.
 */
export function observeInserted<T>(
  ctx: Pick<Context, 'on'>,
  record: (message: UserMessage) => T,
  into: T[],
): void {
  const seen = new Set<string>()
  ctx.on('agent/inbox/inserted', ({ message }) => {
    if (seen.has(message.id)) return
    seen.add(message.id)
    into.push(record(message))
  })
}
