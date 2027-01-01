/**
 * Host-version adapter for the native subagent surface.
 *
 * One bundle serves three DSH lines: 0.2.1-rc.2 (kept inside the compat
 * window), 0.2.2-rc.x (the line this package develops against) and 0.2.3-alpha.x
 * (forward check). Inside that window the host reshaped the subagent runtime:
 *
 * - 0.2.2 flattened `SubagentActivationSpec.request` into the spec itself and
 *   replaced the ownership/child APIs `AgentRegistry.isOwnedBy`,
 *   `SubagentRuntime.listChildren` and `SubagentRuntime.drainChildren` with
 *   `SubagentRuntime.rootOf`, `listDescendants` and `SubagentActivation.dispose`.
 *
 * Which line is mounted is a runtime fact, not a package fact: a bundle's
 * dependency range never describes the host that loaded it, and no Context
 * service exposes the host version. Every branch below therefore probes the
 * service it adapts — `rootOf` is the marker of the tree-ownership runtime
 * (0.2.2+) — and the legacy call is only reached behind that probe.
 *
 * Nothing here changes Nexus behaviour between the lines: a child is still
 * started with the same provider, label, prompt, depth cap and route, listing
 * still reports direct children only, and stopping still waits for a native
 * release instead of claiming one.
 *
 * @module dsh-nexus/agent/host-compat
 */

import type { Agent, AgentRegistry } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentActivation, SubagentProvider, SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import type { CallOwner } from '../runtime/owner.ts'

/** One direct child, as the native catalog reports it. */
export interface DirectChildRow {
  /** Durable child session id. */
  readonly id: SessionId
  /** Catalog mode recorded natively at creation, or `unknown` for a foreign row. */
  readonly mode: 'one-shot' | 'external' | 'continuable' | 'unknown'
  /** Label the catalog carries, when it has one. */
  readonly label?: string
}

/** Everything one native child start needs, independent of the spec shape. */
export interface ChildStartSpec {
  /** Registered in-process provider name (`spawn` or `fork`). */
  readonly provider: string
  /** Display label. */
  readonly label: string
  /** Reserved durable child id. */
  readonly childId: SessionId
  /** The child's user content. */
  readonly prompt: readonly ContentBlock[]
  /** The exact live parent Agent creating the child. */
  readonly parent: Agent
  /** Canonical directory the child was admitted in. */
  readonly cwd: string
  /** Absolute delegation-depth cap for this subtree. */
  readonly maxDepth: number
  /** Child model route; omitted fields keep the parent's. */
  readonly agentOptions?: { readonly provider?: string; readonly model?: string }
  /** Caller-owned cancellation for the start. */
  readonly signal: AbortSignal
}

/** A catalog row as either line hands one back. */
interface HostCatalogRow {
  readonly id: SessionId
  readonly mode?: string
  readonly label?: string
}

/** One descendant row of the 0.2.2 tree walk. */
interface HostDescendantRow extends HostCatalogRow {
  readonly kind: 'child' | 'diagnostic'
  readonly depth?: number
}

/** The 0.2.2+ activation spec: `SubagentStartRequest` fields at the top level. */
interface TreeActivations {
  startActivation(spec: unknown): Promise<SubagentActivation>
}

/** The 0.2.1 activation spec: one `request` object plus the delivery envelope. */
interface ScopedActivations {
  startActivation(spec: unknown): Promise<SubagentActivation>
  listChildren(parentSessionId: SessionId, signal?: AbortSignal): Promise<readonly HostCatalogRow[]>
  drainChildren(parent: Agent, childIds: readonly SessionId[]): Promise<void>
}

/** The 0.2.1 live-agent ownership predicate. */
interface ScopedOwnership {
  isOwnedBy?(id: SessionId, owner: Agent): boolean
}

/**
 * Whether a registered subagent provider runs continuable local children.
 *
 * - 0.3.0+: providers declare the boolean flag `continuable: true` and the
 *   subagent runtime owns child creation directly.
 * - 0.2.1–0.2.3: providers implemented `prepareContinuable()`.
 * @param provider - registered subagent provider.
 * @returns true when children created through this provider are continuable.
 */
export function isContinuableProvider(provider: SubagentProvider): boolean {
  const shape = provider as unknown as { continuable?: unknown; prepareContinuable?: unknown }
  return shape.continuable === true || typeof shape.prepareContinuable === 'function'
}

/**
 * Whether this host is the tree-ownership runtime (0.2.2 and newer).
 *
 * `rootOf` arrived together with the removal of every scoped child API, so its
 * presence is the single marker of that line; the legacy methods are absent
 * exactly when it exists.
 * @param subagents - the mounted subagent runtime.
 * @returns true on 0.2.2+ hosts.
 */
export function usesTreeOwnership(subagents: SubagentRuntime): boolean {
  return typeof (subagents as unknown as { rootOf?: unknown }).rootOf === 'function'
}

/**
 * Start one child activation on either line.
 * @param subagents - the mounted subagent runtime.
 * @param spec - normalized start facts.
 * @returns the exact activation, which owns the child until it is disposed.
 */
export async function startChild(
  subagents: SubagentRuntime,
  spec: ChildStartSpec,
): Promise<SubagentActivation> {
  const request = {
    prompt: spec.prompt,
    parent: spec.parent,
    cwd: spec.cwd,
    maxDepth: spec.maxDepth,
    ...(spec.agentOptions === undefined ? {} : { agentOptions: spec.agentOptions }),
  }
  // Both lines accept the same facts; only their nesting differs, so the flat
  // form and the wrapped form are built from one source and one of them is
  // handed to the runtime that is actually mounted.
  const activation = usesTreeOwnership(subagents)
    ? { provider: spec.provider, label: spec.label, childId: spec.childId, ...request }
    : { provider: spec.provider, label: spec.label, childId: spec.childId, request }
  const start = subagents.startActivation as unknown as TreeActivations['startActivation']
  return start.call(subagents, { ...activation, signal: spec.signal, delivery: 'parent' })
}

/**
 * Count the caller's live direct children.
 *
 * On 0.2.2+ the caller is the durable `parentSession` of the child session; on
 * 0.2.1 it is the runtime creator, which only the registry can answer.
 * @param subagents - the mounted subagent runtime.
 * @param agents - the live agent registry.
 * @param owner - the exact live caller Agent.
 * @returns how many live children this caller owns right now.
 */
export function countLiveChildren(
  subagents: SubagentRuntime,
  agents: AgentRegistry,
  owner: Agent,
): number {
  let count = 0
  if (usesTreeOwnership(subagents)) {
    for (const agent of agents.list()) {
      if (agent.session.header.parentSession === owner.id) count += 1
    }
    return count
  }
  const ownership = agents as unknown as ScopedOwnership
  for (const agent of agents.list()) {
    if (ownership.isOwnedBy?.(agent.id, owner) === true) count += 1
  }
  return count
}

/**
 * List the caller's direct children on either line.
 *
 * 0.2.2 dropped `listChildren` but kept the same catalog behind
 * `listDescendants`, so the direct children are the `depth === 1` child rows;
 * a diagnostic row describes an unreadable branch, not a child.
 * @param subagents - the mounted subagent runtime.
 * @param owner - the exact live caller.
 * @returns direct child rows in catalog order.
 */
export async function listDirectChildren(
  subagents: SubagentRuntime,
  owner: CallOwner,
): Promise<readonly DirectChildRow[]> {
  if (!usesTreeOwnership(subagents)) {
    const legacy = subagents as unknown as ScopedActivations
    return (await legacy.listChildren(owner.sessionId, owner.signal)).map(toDirectChild)
  }
  const descendants = (await subagents.listDescendants(
    owner.sessionId,
    owner.signal,
  )) as unknown as readonly HostDescendantRow[]
  const rows: DirectChildRow[] = []
  for (const row of descendants) {
    if (row.kind !== 'child' || row.depth !== 1) continue
    rows.push(toDirectChild(row))
  }
  return rows
}

/**
 * Release one child's activation and wait for the native receipt.
 *
 * 0.2.1 offers a targeted drain; 0.2.2 removed it and publishes only
 * `SubagentActivation.dispose`, so the activation Nexus kept from `startChild`
 * is the targeted release. A child with no retained activation (started by an
 * earlier tool instance or before a restart) has nothing resident this call may
 * release, and the caller reports whatever write scope still remains instead of
 * claiming a release that did not happen.
 * @param subagents - the mounted subagent runtime.
 * @param owner - the exact live caller.
 * @param childId - the child to release.
 * @param activation - the activation Nexus retained for that child, if any.
 */
export async function releaseChild(
  subagents: SubagentRuntime,
  owner: CallOwner,
  childId: SessionId,
  activation: SubagentActivation | undefined,
): Promise<void> {
  // A handle releases exactly this child on both lines: 0.2.1 documents
  // `dispose()` as "stop and release this activation and its owned
  // descendants", 0.2.2 narrows it to "only this activation". The batch drain
  // is only a fallback for a child started before we kept handles.
  if (activation !== undefined) {
    await activation.dispose()
    return
  }
  if (!usesTreeOwnership(subagents)) {
    const legacy = subagents as unknown as ScopedActivations
    await legacy.drainChildren(owner.agent, [childId])
  }
}

/** Normalize one catalog row, refusing to widen an unknown native mode. */
function toDirectChild(row: HostCatalogRow): DirectChildRow {
  const mode = row.mode
  return {
    id: row.id,
    mode: mode === 'one-shot' || mode === 'external' || mode === 'continuable' ? mode : 'unknown',
    ...(row.label === undefined ? {} : { label: row.label }),
  }
}
