/**
 * Child concurrency under the native rules.
 *
 * Nexus used to serialize writers by granting one exclusive scope over a whole
 * granted workspace root, shared by every Nexus session. The host itself has no
 * such rule: it admits children by depth and concurrency, and fences writes by
 * the sandbox policy. These cases pin the corrected contract: two writers of one
 * tree are admitted side by side, a legacy reservation cannot block a workspace,
 * and a rejected start never reserves anything.
 *
 * @module dsh-nexus/test/agent/concurrency
 */

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { DEFAULT_SETTINGS } from '../../src/runtime/defaults.ts'
import type { NexusStore } from '../../src/storage/store.ts'
import { createAgentTool } from '../../src/agent/tool.ts'
import { registerChildPolicy } from '../../src/agent/policy.ts'
import { mountNexusStoreFixture, type NexusStoreFixture } from '../support/fixtures.ts'
import { mountSubagentHarness, waitFor, type SubagentHarness } from '../support/agent-harness.ts'

/** One open case. */
interface OpenCase {
  readonly harness: SubagentHarness
  readonly store: NexusStoreFixture
  readonly openStore: NexusStore
  readonly parent: Agent
  call(args: Record<string, unknown>): Promise<ToolExecutionResult>
}

/** Cases still open, disposed after each test. */
const open: { harness: SubagentHarness; store: NexusStoreFixture; close: () => Promise<void> }[] = []

afterEach(async () => {
  for (const entry of open.splice(0)) {
    await entry.close()
    await entry.store.dispose()
    await entry.harness.dispose()
  }
})

/**
 * Mount the real native stack with the `agent` tool registered.
 * @param options - whether child model turnout is held open.
 * @returns the open case.
 */
async function openCase(options: { hold?: boolean | 'children' } = {}): Promise<OpenCase> {
  const harness = await mountSubagentHarness({ hold: options.hold ?? 'children' })
  const store = await mountNexusStoreFixture()
  const openStore = await store.open()
  const settings = () => DEFAULT_SETTINGS
  const disposePolicy = registerChildPolicy(harness.ctx, openStore, settings)
  harness.register(createAgentTool(harness.ctx, openStore, settings))
  const parent = await harness.createParent('concurrency-parent')
  open.push({ harness, store, close: async () => { disposePolicy(); await openStore.dispose() } })
  return {
    harness,
    store,
    openStore,
    parent,
    call: (args) => harness.call('agent', args, parent),
  }
}

/** The value of a successful result. */
function valueOf(result: ToolExecutionResult): Record<string, unknown> {
  if (result.isError) throw new Error(`expected success: ${JSON.stringify(result.error)}`)
  return result.value as Record<string, unknown>
}

describe('child write concurrency', () => {
  it('admits two writers of one granted workspace at the same time', async () => {
    const testCase = await openCase()
    const { harness } = testCase
    const scope = join(harness.workspace, 'shared-tree')
    await mkdir(scope, { recursive: true })

    const first = await testCase.call({ action: 'start', task: 'write left', access: 'write', cwd: scope })
    const second = await testCase.call({ action: 'start', task: 'write right', access: 'write', cwd: scope })

    expect(first.isError, JSON.stringify(first.error)).toBe(false)
    expect(second.isError, JSON.stringify(second.error)).toBe(false)
    const firstId = valueOf(first).childId as string
    const secondId = valueOf(second).childId as string
    expect(firstId).not.toBe(secondId)

    // Both are live children of this session, not a refused reservation.
    await waitFor(
      () => harness.ctx.agents.get(SessionId(firstId)) !== undefined && harness.ctx.agents.get(SessionId(secondId)) !== undefined,
      'both writers to be published',
    )
    harness.releaseAll()
  })

  it('admits a writer while another session already writes the same workspace', async () => {
    const first = await openCase()
    const scope = join(first.harness.workspace, 'cross-session')
    await mkdir(scope, { recursive: true })
    const startedByFirst = valueOf(await first.call({ action: 'start', task: 'first session writer', access: 'write', cwd: scope }))
    expect(startedByFirst.childId).toBeTypeOf('string')

    // A second delegating session in the same workspace: the host has no
    // cross-session writer rule, so Nexus must not invent one.
    const second = await openCase()
    const otherScope = join(second.harness.workspace, 'cross-session')
    await mkdir(otherScope, { recursive: true })
    const startedBySecond = await second.call({ action: 'start', task: 'second session writer', access: 'write', cwd: otherScope })
    expect(startedBySecond.isError, JSON.stringify(startedBySecond.error)).toBe(false)

    first.harness.releaseAll()
    second.harness.releaseAll()
  })

  it('ignores a legacy durable reservation left by an older build', async () => {
    const testCase = await openCase()
    const { harness, openStore } = testCase
    const scope = join(harness.workspace, 'legacy-tree')
    await mkdir(scope, { recursive: true })
    // Exactly what the removed exclusive-scope table kept: a child id and root.
    // Nothing consults it any more, so the tree is admitted normally.
    await openStore.putWriteScope({ childId: 'legacy-child', root: scope })

    const started = await testCase.call({ action: 'start', task: 'writer after legacy build', access: 'write', cwd: scope })
    expect(started.isError, JSON.stringify(started.error)).toBe(false)
    harness.releaseAll()
  })

  it('does not reserve anything when the native start is rejected', async () => {
    const testCase = await openCase()
    const { harness } = testCase
    const scope = join(harness.workspace, 'rejected-tree')
    await mkdir(scope, { recursive: true })

    const original = SubagentRuntime.prototype.startActivation
    SubagentRuntime.prototype.startActivation = function rejectStart() {
      return Promise.reject(new Error('native start rejected after publication'))
    } as unknown as typeof SubagentRuntime.prototype.startActivation
    try {
      const refused = await testCase.call({ action: 'start', task: 'write it', access: 'write', cwd: scope })
      expect(refused.isError).toBe(true)
    } finally {
      SubagentRuntime.prototype.startActivation = original
    }

    // The next writer of the same tree is admitted: a failed start leaves no
    // durable write authority behind.
    const later = await testCase.call({ action: 'start', task: 'writer after failed start', access: 'write', cwd: scope })
    expect(later.isError, JSON.stringify(later.error)).toBe(false)
    harness.releaseAll()
  })
})
