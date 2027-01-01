/**
 * The fixed composition of the Nexus preset.
 *
 * A preset declares its own module list; it inherits nothing from `standard`.
 * The Web surface disables every agent-plane row on the host and lets each
 * preset mount its own, so "what a Nexus session gets" is exactly this list.
 * The rows therefore fall into three groups, and the grouping is the contract:
 *
 * 1. **Nexus's own** — `dsh-nexus/preset`, this package's sub-entry, which
 *    registers the Nexus tools, the persona contribution and the Agent
 *    membership inside the generation scope. It carries no state: the host row
 *    owns the runtime.
 * 2. **Kept native rows** — capabilities that are NOT part of what Nexus
 *    replaces, so the native implementation is mounted exactly as shipped:
 *    `agent-instructions` (the project instruction surface), `time-context`
 *    (the clock a model needs to interpret dates), `skill-filesystem` +
 *    `tool-skill` (native skill discovery and loader), `command-goal` +
 *    `tool-goal` (the human `/goal` command and the model's goal tools over the
 *    host goal service), the `planning` group with `plan-mode` (`/plan`,
 *    `exit_plan_mode`, the reviewed plan exit), `tool-schedule` (the host
 *    scheduled-task surface), `tool-ask-user`, `tool-todo` and `present`.
 * 3. **Replaced native rows** — deliberately absent: `tool-fs`,
 *    `tool-fs-search`, `tool-bash`, `tool-pwsh`, `tool-jobs`, `tool-web`, the
 *    `tool-subagent*` family, `workflow-ptc` and `tool-workflow`. Nexus covers
 *    those capabilities with its own tools, and a preset does not mount two
 *    implementations of one capability.
 *
 * Only rows that EVERY supported host line declares for its own standard preset
 * are listed here statically. Capabilities that differ between those lines —
 * the Office document tools (`dsh-tool-office` on 0.2.2, `dsh-tool-document` on
 * 0.2.3), `tool-cordis`, and the shipped `dsh-doc` skill directory — are not
 * guessed: a module a host line does not ship would make this whole preset
 * unusable, which is a worse failure than a missing feature. They arrive with
 * the host-declaration-derived compose step, which reads the deployment's own
 * `standard` declaration instead of assuming one.
 *
 * The compaction group is isolated (`compaction`/`toolResultPruner` realms) for
 * the same reason the native presets isolate it: a Nexus generation must own
 * the one mechanism its Agents use, and an isolated realm means the group
 * cannot reach into — or be reached by — the host's own mechanism. The human
 * `/compact` command is mounted beside that decision rather than inside it, so
 * a host realm that already owns the mechanism keeps the command.
 *
 * @module dsh-nexus/preset/definition
 */

import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import type { Config } from '../config.ts'
import { NexusError } from '../runtime/errors.ts'
import type { NativeComposition } from './native.ts'

/** Stable preset id a session records and the console selects. */
export const NEXUS_PRESET_ID = 'nexus'

/** Display name of the preset in the native selection roster. */
export const NEXUS_PRESET_NAME = 'Nexus'

/** Loader entry id of this package's preset sub-entry. */
export const NEXUS_PRESET_ROW_ID = 'dsh-nexus-runtime'

/** Module specifier of the preset contribution sub-entry. */
export const NEXUS_PRESET_ENTRY = '@adcage/dsh-nexus/preset'

/** Roster position: after the native `standard` preset (order 1). */
export const NEXUS_PRESET_ORDER = 2

/** Byte budget for the project instruction file, matching the native preset. */
export const NEXUS_INSTRUCTIONS_MAX_BYTES = 65_536

/** The native tool-result pruning budgets of the isolated Nexus mechanism. */
export const NEXUS_PRUNER_LIMITS = Object.freeze({
  thresholdChars: 8_192,
  headChars: 4_096,
  tailChars: 1_024,
})

/**
 * The plan-mode guidance a Nexus session follows while planning.
 *
 * This is the text the supported host lines ship in their own `standard`
 * preset, carried verbatim: plan mode's only required configuration is this
 * guidance, and rewriting it here would be an unmeasured change to how planning
 * behaves rather than a composition decision. It reaches the model only while
 * plan mode is active.
 */
export const NEXUS_PLAN_MODE_SECTION = `You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode. Imperative language to implement changes means plan the implementation, not execute it. A user's conversational agreement — including an answer confirming something you asked — approves nothing and does not end plan mode; fold the confirmed decision into the plan and submit it through exit_plan_mode.

Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository. Do not edit or write files, change configuration, run formatters or code generation that rewrites tracked files, commit, or otherwise carry out the plan. Prefer existing functions and patterns over new machinery.

The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Do not use todo_write to track this planning phase: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.

Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.

Make the plan decision-complete: state the goal and success criteria; group implementation changes by subsystem; identify public API, schema, and data-flow changes; cover edge cases, failure modes, tests, acceptance criteria, and explicit assumptions. Keep it concise enough to review but detailed enough that another engineer can implement it without making design decisions.

When ready, call exit_plan_mode with the complete plan markdown, starting with a # title. Make exit_plan_mode the only and final tool call in that assistant response: it presents the plan for approval, and implementation begins only in a later step after approval. Do not paste the final plan as a plain reply or ask "should I proceed?" through prose or ask_user_question. If review rejects it, incorporate the feedback and present again. If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.
`

/** One declared child row of the definition. */
type PresetRow = PresetDefinition['plugins'][number]

/**
 * The native rows a Nexus generation keeps as shipped.
 *
 * Each one is an agent-plane row the Web host deliberately does not mount, so a
 * preset that omits it silently removes the capability from every session of
 * that preset. None of them overlaps a Nexus tool: they are the clock, the goal
 * surface, the plan surface, the scheduler, the question tool, the todo tracker
 * and the deliverable declaration.
 * @returns fresh rows in declaration order.
 */
function keptNativeRows(): PresetRow[] {
  return [
    { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
    { id: 'command-goal', name: '@deepseek-ai/dsh-command-goal' },
    { id: 'tool-goal', name: '@deepseek-ai/dsh-tool-goal' },
    {
      id: 'planning',
      name: 'cordis:group',
      group: true,
      // Isolated for the same reason the native preset isolates it: `planMode`
      // is a per-generation service, and two presets in one process must not
      // share one plan state.
      isolate: { planMode: true },
      config: [
        {
          id: 'plan-mode',
          name: '@deepseek-ai/dsh-plan-mode',
          config: { section: NEXUS_PLAN_MODE_SECTION },
        },
      ],
    },
    { id: 'tool-schedule', name: '@deepseek-ai/dsh-tool-schedule' },
    { id: 'tool-ask-user', name: '@deepseek-ai/dsh-tool-ask-user' },
    {
      id: 'tool-todo',
      name: '@deepseek-ai/dsh-tool-todo',
      config: { allowParallelInProgress: true },
    },
    { id: 'present', name: '@deepseek-ai/dsh-tool-present' },
  ]
}

/**
 * The rows every Nexus generation mounts.
 *
 * Kept as a function so each call produces a fresh, mutable array: the registry
 * stores the definition and the console serializes it, and sharing one frozen
 * array between callers would make a later edit of one visible in another.
 * @param deployment - validated row configuration of the `dsh-nexus` host row.
 * @returns the rows in declaration order.
 */
function baseRows(deployment: Config): PresetRow[] {
  return [
    {
      id: NEXUS_PRESET_ROW_ID,
      name: NEXUS_PRESET_ENTRY,
      // The row repeats the deployment config so the composition itself shows
      // which executables the installation asked for. Behaviour still reads the
      // runtime's committed snapshot, which is the one authority.
      config: {
        ...(deployment.bashPath === undefined ? {} : { bashPath: deployment.bashPath }),
        ...(deployment.pwshPath === undefined ? {} : { pwshPath: deployment.pwshPath }),
      },
    },
    {
      id: 'agent-instructions',
      name: '@deepseek-ai/dsh-agent-instructions',
      config: { maxBytes: NEXUS_INSTRUCTIONS_MAX_BYTES },
    },
    { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' },
    { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
    ...keptNativeRows(),
  ]
}

/**
 * The isolated compaction group a Nexus generation mounts when it inherits none.
 * @returns one group row holding the backend, the human command and the pruner.
 */
function compactionRow(): PresetRow {
  return {
    id: 'compaction',
    name: 'cordis:group',
    group: true,
    isolate: { compaction: true, toolResultPruner: true },
    config: [
      { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
      { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
      {
        id: 'tool-result-pruner',
        name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
        config: { ...NEXUS_PRUNER_LIMITS },
      },
    ],
  }
}

/**
 * The human `/compact` command on its own, for the branch where the host realm
 * already owns the mechanism: the command reads whichever compaction service is
 * effective, so it belongs outside the isolated group and must not disappear
 * with the group it used to sit in.
 * @returns the bare command row.
 */
function commandCompactRow(): PresetRow {
  return { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' }
}

/**
 * Build the Nexus preset definition.
 *
 * @param config - validated deployment configuration of the `dsh-nexus` row.
 * @param native - what the host realm already supplies.
 * @returns the definition the host row registers under {@link NEXUS_PRESET_ID}.
 * @throws NexusError `UNSUPPORTED_CAPABILITY` when the inherited compaction
 *   capability is ambiguous; mounting a second mechanism or assuming the
 *   partial one is complete would both be guesses.
 */
export function createNexusPreset(config: Config, native: NativeComposition): PresetDefinition {
  if (native.compaction === 'ambiguous') {
    throw new NexusError(
      'UNSUPPORTED_CAPABILITY',
      `cannot compose the Nexus preset: the inherited compaction capability is ambiguous. ${native.evidence.join('; ')}`,
    )
  }
  const rows = baseRows(config)
  rows.push(native.compaction === 'host' ? commandCompactRow() : compactionRow())
  return {
    id: NEXUS_PRESET_ID,
    name: NEXUS_PRESET_NAME,
    description:
      native.compaction === 'host'
        ? 'Nexus: files, shell, web, internal agents, native skills/questions/todos/goals/planning/schedule/present and the host compaction mechanism.'
        : 'Nexus: files, shell, web, internal agents, native skills/questions/todos/goals/planning/schedule/present and an isolated compaction mechanism.',
    order: NEXUS_PRESET_ORDER,
    plugins: rows,
  }
}
