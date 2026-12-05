/**
 * `dsh-nexus/preset` — the Nexus preset contribution row.
 *
 * This module is the child entry of the Nexus preset definition. It runs inside
 * the preset generation's own Cordis scope, once per generation, and owns
 * exactly what a generation contributes:
 *
 * - the six Nexus tools (`read`, `write`, `edit`, `shell`, `web`, `agent`) with
 *   their observation policy, registered in the generation scope so they shadow
 *   the native tools of the same name for Nexus sessions only;
 * - the persona system-prompt section of the Nexus persona, per Agent;
 * - the exact-Agent membership the runtime needs;
 * - the generation's cleanup facts, reported to the runtime instead of being
 *   logged as a hope.
 *
 * It deliberately applies no tool-name policy. The public tool registry exposes
 * no provenance — a `ToolDefinition`/`ToolSchema` has no owner and
 * `tools.restrict` takes plain name masks — so a name can never prove that a
 * FIRST-PARTY plugin registered it. Filtering the names Nexus "replaces" would
 * therefore also hide an unrelated third-party `bash`/`subagent`/`job_list`,
 * which is a capability the user installed. Nexus does not need such a filter to
 * avoid duplicates of its own making: the preset definition mounts none of the
 * replaced native rows, and a same-name tool registered by a third party (or by
 * the host composition) stays visible beside the Nexus tool that covers a
 * similar capability. That co-existence is reported honestly in the tests and
 * the task report, never resolved by guessing ownership.
 *
 * It owns no state: the store, settings, coordinator, prompt-session owner and
 * saved-result repository belong to the host row's {@link NexusRuntime}, which
 * this row only injects. A second generation therefore joins the same state
 * instead of opening a second store, and unloading a generation never disposes
 * the runtime.
 *
 * The native terminal capability belongs to the generation, not to the host:
 * the deployed profile provides no host-level `terminals` service (each native
 * preset owns one inside an isolated group), so this row mounts the shipped
 * registry in its own isolated scope and registers the native backends through
 * that same scope. The host row deliberately registers none — doing so would
 * land them in a realm no generation can reach.
 *
 * @module dsh-nexus/preset
 */

import { Context } from '@deepseek-ai/cordis'
import { agentCarrier, type Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { Config as NexusConfigSchema } from '../config.ts'
import type { Config as NexusRowConfig } from '../config.ts'
import { registerChildPolicy } from '../agent/policy.ts'
import { createAgentTool } from '../agent/tool.ts'
import { createFsTools } from '../fs/read.ts'
import { registerPromptSections } from '../prompts/register.ts'
import { NexusError } from '../runtime/errors.ts'
import type { NexusAgentMembership, NexusCleanupReport, NexusRuntime } from '../runtime/service.ts'
import { NEXUS_TOOL_KEYS, type NexusToolKey } from '../protocol.ts'
import { registerTerminalBackends } from '../shell/terminals.ts'
import { createShellSurface, type ShellToolSurface } from '../shell/tool.ts'
import { createWebTool } from '../web/tool.ts'
import TerminalService from '@deepseek-ai/dsh-terminal'

/** Loader row id of this sub-entry; distinct from the package name on purpose. */
export const name = 'dsh-nexus-runtime'

/**
 * Services this row reads at activation or on the cold path.
 *
 * Declaring them keeps the row pending until the composition can actually serve
 * a call, instead of activating and failing on the first request. Optional
 * services read per call (`attachments`, `llm`, `sessionQuery`) are deliberately
 * absent: a text-only deployment is complete without them, and each call
 * reports the missing capability itself.
 *
 * `terminals` is deliberately NOT here: the deployed profile has no host-level
 * terminal service (the native presets each own one inside their generation
 * scope), and this row provides its own — a row that both required and provided
 * the same service would wait on itself forever.
 */
export const inject: readonly string[] = Object.freeze([
  'nexusRuntime',
  'tools',
  'agents',
  'systemPrompt',
  'fs',
  'sessions',
  'workingDirectory',
  'sandboxPolicy',
  'sandbox',
  'shellEnv',
  'subprocess',
  'jobs',
  'web',
  'subagents',
])

/** The row's own configuration schema; mirrors the deployment config. */
export const Config = NexusConfigSchema

/**
 * Refuse a Nexus tool call that no exact live Nexus Agent owns.
 *
 * Membership is the runtime's exact-Agent set and liveness is the native
 * registry's own entry identity, so a session id that happens to match — a
 * restarted session, an Agent of another preset — authorizes nothing.
 * @param ctx - generation scope providing the Agent registry.
 * @param runtime - the host runtime holding membership.
 * @param tool - definition being guarded, used for the message.
 * @param exec - the registry's run context.
 */
function assertNexusCaller(ctx: Context, runtime: NexusRuntime, tool: ToolDefinition, exec: ToolRunContext): void {
  const agent = exec.agent
  if (agent === undefined) {
    throw new NexusError('NO_AGENT', `${tool.name} needs a Nexus session; this run has no calling agent`)
  }
  if (ctx.agents.get(agent.id) !== agent) {
    throw new NexusError(
      'NO_AGENT',
      `${tool.name} refused: the calling agent is not the live agent of session "${agent.id}"`,
    )
  }
  if (!runtime.isNexusAgent(agent)) {
    throw new NexusError(
      'NO_AGENT',
      `${tool.name} refused: session "${agent.id}" is not running the Nexus preset`,
    )
  }
}

/**
 * Wrap one tool so it answers only an exact live Nexus Agent.
 *
 * Every other field — schema, renderers, concurrency classification, the
 * original `execute` and the execution context it receives — is passed through
 * unchanged, so the shell tool still sees the registry's original
 * `ToolRunContext` and its cancellation.
 * @param ctx - generation scope providing the Agent registry.
 * @param runtime - the host runtime holding membership.
 * @param tool - the definition to guard.
 * @returns the guarded definition.
 */
function guardNexusTool(
  ctx: Context,
  runtime: NexusRuntime,
  tool: ToolDefinition,
  isDisabled: (name: string) => boolean,
): ToolDefinition {
  const execute = tool.execute
  return Object.freeze({
    ...tool,
    async execute(args: unknown, exec: ToolRunContext): Promise<unknown> {
      assertNexusCaller(ctx, runtime, tool, exec)
      // The restriction keeps a disabled tool out of the model's visible set; a
      // call that still arrives (a stale cached schema, a hand-written client)
      // is refused here instead of running with authority the settings removed.
      if (isDisabled(tool.name)) {
        throw new NexusError(
          'TOOL_DISABLED',
          `${tool.name} is disabled for this Nexus session by its stored tool settings`,
        )
      }
      return execute.call(tool, args, exec)
    },
  })
}

/**
 * Register the Nexus contributions of one preset generation.
 *
 * Called by the Loader when this row activates; everything it creates is owned
 * by `ctx`, and the cleanup facts a generation can actually prove are attached
 * to the runtime so its teardown reports them.
 * @param ctx - the generation scope.
 * @param config - the row configuration (deployment executables); behaviour
 *   still reads the runtime's committed snapshot.
 */
export function apply(ctx: Context, config: NexusRowConfig): void {
  const runtime = ctx.nexusRuntime
  const settings = () => runtime.getSettings().value
  const shellConfig = () => runtime.getShellConfig()
  // The row config mirrors the deployment config; the runtime owns the one
  // authoritative copy, so a divergence here can never change behaviour.
  void config

  // A preset generation gets the `terminals` service from its own scope, never
  // from the host: `standard` mounts it inside an isolated group, so no
  // host-level instance exists to inherit. `isolate` keeps this generation's
  // instance separate from any outer one (a sibling preset's, or a harness's)
  // and lets a second generation mount its own without a duplicate-service
  // failure.
  const terminalScope = ctx.isolate('terminals')
  // The generation owns the terminal registry and its native backends: the
  // deployed profile provides none, so a generation that did not mount them
  // here would stay pending and serve no tools at all. Both are mounted before
  // the shell surface so its controllers attach to this generation's instance.
  terminalScope.plugin(TerminalService)
  ctx.effect(() => registerTerminalBackends(terminalScope, shellConfig), 'dsh-nexus terminal backends')

  const shell: ShellToolSurface = createShellSurface(terminalScope, shellConfig)
  const tools: readonly ToolDefinition[] = [
    ...createFsTools(ctx, settings),
    shell.tool,
    createWebTool(ctx, runtime.store, settings, runtime.webResults),
    createAgentTool(ctx, runtime.store, settings, runtime.coordinator),
  ]
  // Read per call: a settings save is effective for the next call and for the
  // next request's schema, without rebuilding this generation.
  const isDisabled = (name: string): boolean =>
    (NEXUS_TOOL_KEYS as readonly string[]).includes(name) && settings().tools[name as NexusToolKey] === false
  for (const tool of tools) ctx.tools.register(guardNexusTool(ctx, runtime, tool, isDisabled))

  // Membership precedes the prompt section so a failed creation still reaches
  // the release edge: the serial `agent/created` dispatch rolls back into
  // `agent/disposed`, and the exact instance is the only key used.
  const memberships = new Map<Agent, NexusAgentMembership>()
  // The restriction layers this generation applied, per exact Agent. `restrict`
  // is the native seam: it narrows what one Agent inherits, and its disposer
  // lifts the mask, so a settings change never needs a new generation.
  const restrictions = new Map<Agent, () => void>()
  const applyRestrictions = (agent: Agent): void => {
    restrictions.get(agent)?.()
    restrictions.delete(agent)
    const deny = NEXUS_TOOL_KEYS.filter((key) => settings().tools[key] === false)
    if (deny.length === 0) return
    restrictions.set(agent, agent.ctx.tools.restrict({ deny }))
  }
  const enter = (agent: Agent): void => {
    if (memberships.has(agent)) return
    memberships.set(agent, runtime.markNexusAgent(agent))
    applyRestrictions(agent)
  }
  const leave = (agent: Agent): void => {
    restrictions.get(agent)?.()
    restrictions.delete(agent)
    memberships.get(agent)?.release()
    memberships.delete(agent)
  }
  const onCreated = ctx.on('agent/created', ({ agent }) => {
    enter(agent)
    return undefined
  })
  // The GUI creates a blank Agent before its mode picker is used. Selecting
  // Nexus rebinds that same Agent without another creation event. This native
  // scope-filtered edge proves it is executing THIS generation before tools run.
  const onStep = ctx.on('agent/pre-step', ({ agent }, next) => {
    enter(agent)
    return next()
  })
  // Selection has no scoped carrier, so consult DSH's own Agent carrier filter
  // before entering. This distinguishes retained generations as well as preset
  // ids and applies tool restrictions before the first schema is assembled.
  const onSelected = ctx.on('agent-preset/selected', (sessionId) => {
    const agent = ctx.agents.get(sessionId)
    if (agent === undefined) return
    leave(agent)
    const carrier = agentCarrier(agent)
    const filter = (carrier as unknown as { [Context.filter]: (ctx: Context) => boolean })[Context.filter]
    if (filter.call(carrier, ctx)) enter(agent)
  })
  const onDisposed = ctx.on('agent/disposed', ({ agent }) => leave(agent))
  let membershipReleased = false
  const releaseMemberships = (): void => {
    if (membershipReleased) return
    membershipReleased = true
    onCreated()
    onStep()
    onSelected()
    onDisposed()
    for (const release of restrictions.values()) release()
    restrictions.clear()
    for (const membership of memberships.values()) membership.release()
    memberships.clear()
  }

  // A saved settings record applies to sessions already running: the next
  // assembled request reads the rebuilt restriction, without rebuilding this
  // generation or restarting the runtime.
  ctx.effect(() => runtime.onSettingsChange(() => {
    for (const agent of memberships.keys()) applyRestrictions(agent)
  }), 'dsh-nexus tool restrictions')

  const promptSections = registerPromptSections(ctx, runtime.prompts)
  // Delegation policy: the narrow access mode and the write scope of a Nexus
  // child are enforced on the child's own creation edge, which the loop runs
  // before that child's first request. Registered per generation because the
  // hooks are scope-filtered; the store, the coordinator and the settings
  // reader they use are the runtime's single instances.
  const childPolicy = registerChildPolicy(ctx, runtime.store, runtime.coordinator, settings)

  const detachShell = runtime.attach('shell', (): Promise<NexusCleanupReport> => shell.dispose())
  const detachFacts = runtime.trackManagedResources(shell.facts())
  const detachPrompts = runtime.attach('prompt-sections', () => promptSections())
  const detachMembers = runtime.attach('nexus-agents', () => releaseMemberships())
  const detachPolicy = runtime.attach('child-policy', () => childPolicy())

  // A generation unload withdraws its own registrations. The shell surface's real
  // disposal report is joined and published BEFORE the attachment is detached: a
  // range it could not prove cleaned stays owed to the root runtime instead of
  // disappearing with this generation. If the report cannot be joined, the
  // attachment is deliberately left for the runtime's own drain.
  ctx.effect(() => async () => {
    let report: NexusCleanupReport | undefined
    try {
      report = await shell.dispose()
    } catch {
      report = undefined
    }
    if (report !== undefined) {
      runtime.reportCleanup('shell', report)
      detachShell()
    }
    detachFacts()
    detachPrompts()
    detachMembers()
    detachPolicy()
  }, 'dsh-nexus generation attachments')
}
