/**
 * The native ambient surfaces a Nexus session keeps.
 *
 * Nexus replaces the file, shell, network and delegation tools with its own
 * six. Everything else the shipped product gives an Agent is NOT a replacement
 * target, and the Web host deliberately leaves those agent-plane rows to the
 * preset — so this preset has to mount them or the capability disappears from
 * every Nexus session.
 *
 * These cases drive the real preset generation and the real tool/command
 * registries, so what they assert is what a model request and the composer
 * actually see. The `standard` fixture in the harness mounts only the skill,
 * question and todo rows, which is what lets the last case prove the other
 * surfaces really come from this preset rather than from the host.
 *
 * @module dsh-nexus/test/preset/ambient
 */

import { describe, expect, it } from 'vitest'
import { NEXUS_PRESET_ID } from '../../src/preset/definition.ts'
import { mountPresetHarness } from '../support/preset-harness.ts'

/**
 * The ambient tools a Nexus session must expose from the first turn.
 *
 * Only the two schedule names every supported host line shares are pinned:
 * 0.2.1 ships `schedule_delete`/`schedule_update` where later lines ship
 * `schedule_view`/`schedule_edit`, so naming the whole quartet here would pin a
 * host version instead of the capability. The tools are gated on the host
 * `schedule` service, so their presence at all proves the surface is wired.
 */
const KEPT_TOOLS = [
  'skill',
  'ask_user_question',
  'todo_write',
  'get_goal',
  'create_goal',
  'update_goal',
  'schedule_create',
  'schedule_list',
  'present',
] as const

/** The native ambient modules every Nexus generation composes. */
const KEPT_MODULES = [
  '@deepseek-ai/dsh-agent-instructions',
  '@deepseek-ai/dsh-time-context',
  '@deepseek-ai/dsh-skill-filesystem',
  '@deepseek-ai/dsh-tool-skill',
  '@deepseek-ai/dsh-command-goal',
  '@deepseek-ai/dsh-tool-goal',
  '@deepseek-ai/dsh-plan-mode',
  '@deepseek-ai/dsh-tool-schedule',
  '@deepseek-ai/dsh-tool-ask-user',
  '@deepseek-ai/dsh-tool-todo',
  '@deepseek-ai/dsh-tool-present',
] as const

/** The native modules Nexus replaces, which must never be composed. */
const REPLACED_MODULES = [
  '@deepseek-ai/dsh-tool-fs',
  '@deepseek-ai/dsh-tool-fs-search',
  '@deepseek-ai/dsh-tool-bash',
  '@deepseek-ai/dsh-tool-pwsh',
  '@deepseek-ai/dsh-tool-jobs',
  '@deepseek-ai/dsh-tool-web',
  '@deepseek-ai/dsh-tool-subagent-control',
  '@deepseek-ai/dsh-tool-subagent',
  '@deepseek-ai/dsh-tool-workflow',
  '@deepseek-ai/dsh-workflow-ptc',
] as const

describe('native ambient surfaces', () => {
  it('exposes the clock, goal, plan, schedule and deliverable surfaces to a nexus session', async () => {
    const harness = await mountPresetHarness({})
    try {
      await harness.startNexus()
      const agent = await harness.createAgent('ambient-nexus', NEXUS_PRESET_ID)
      await harness.runTurn(agent, 'what can you do')

      const tools = harness.toolNamesOf(agent)
      for (const tool of KEPT_TOOLS) expect(tools, tool).toContain(tool)

      // The human command plane, read the way the composer reads it: `/goal`
      // and `/compact` reach this exact Agent and nothing else in the harness.
      const commands = harness.ctx.commands.list(agent).map((command) => command.name)
      expect(commands).toEqual(expect.arrayContaining(['goal', 'compact', 'plan']))
    } finally {
      await harness.dispose()
    }
  }, 60_000)

  it('admits exit_plan_mode only after the session really entered plan mode', async () => {
    const harness = await mountPresetHarness({})
    try {
      await harness.startNexus()
      const agent = await harness.createAgent('ambient-plan', NEXUS_PRESET_ID)
      await harness.runTurn(agent, 'first')

      // The native `/plan` channel is what admits the reviewed exit here. The
      // tool's presence BEFORE entry is not asserted: 0.2.1 registers it
      // unconditionally, while later lines admit it on entry.
      const execution = await harness.ctx.commands.execute(
        agent,
        '/plan design the migration',
        [],
        new AbortController().signal,
      )
      expect(execution?.result.kind).not.toBe('error')

      await harness.runTurn(agent, 'plan it')
      expect(harness.toolNamesOf(agent)).toContain('exit_plan_mode')
    } finally {
      await harness.dispose()
    }
  }, 60_000)

  it('mounts every kept native row exactly once and none of the replaced rows', async () => {
    const harness = await mountPresetHarness({})
    try {
      await harness.startNexus()
      await harness.createAgent('ambient-rows', NEXUS_PRESET_ID)
      const rows = await harness.presetRows(NEXUS_PRESET_ID)
      const modules = rows.map((row) => row.moduleName)

      for (const module of KEPT_MODULES) {
        expect(modules.filter((name) => name === module), `${module} count`).toHaveLength(1)
      }
      for (const module of REPLACED_MODULES) {
        expect(modules, module).not.toContain(module)
      }
      // The kept rows are enabled, not merely declared.
      const disabled = rows.filter((row) => !row.enabled).map((row) => row.moduleName)
      expect(disabled).toEqual([])
    } finally {
      await harness.dispose()
    }
  }, 60_000)

  it('keeps /compact and the goal surface when the host realm already owns the mechanism', async () => {
    const harness = await mountPresetHarness({ hostCompaction: 'pair' })
    try {
      await harness.startNexus()
      const agent = await harness.createAgent('ambient-inherited', NEXUS_PRESET_ID)
      await harness.runTurn(agent, 'compact please')

      // The command is composed on its own here: the isolated group that holds
      // it in the other branch would hide the host engine it reads.
      const modules = (await harness.presetRows(NEXUS_PRESET_ID)).map((row) => row.moduleName)
      expect(modules).toContain('@deepseek-ai/dsh-command-compact')
      expect(modules).not.toContain('@deepseek-ai/dsh-compaction-basic')
      expect(modules).not.toContain('@deepseek-ai/dsh-compaction-tool-result-pruner')
      expect(harness.ctx.commands.list(agent).map((command) => command.name)).toContain('compact')
      // And the command really reads the inherited engine through the scope
      // chain, so a `/compact` run has a backend.
      expect(agent.ctx.get('compaction')).toBeDefined()
    } finally {
      await harness.dispose()
    }
  }, 60_000)

  it('keeps those surfaces off a standard session, so they come from this preset', async () => {
    const harness = await mountPresetHarness({})
    try {
      await harness.startNexus()
      const standard = await harness.createAgent('ambient-standard', 'standard')
      await harness.runTurn(standard, 'what can you do')

      const tools = harness.toolNamesOf(standard)
      for (const tool of ['get_goal', 'exit_plan_mode', 'present', 'schedule_create']) {
        expect(tools, tool).not.toContain(tool)
      }
      expect(harness.ctx.commands.list(standard).map((command) => command.name)).not.toContain('goal')
    } finally {
      await harness.dispose()
    }
  }, 60_000)
})
