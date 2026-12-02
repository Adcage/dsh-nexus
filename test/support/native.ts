/**
 * Test-side adapters for the native subagent seams that changed between the
 * supported hosts.
 *
 * Production code reaches the same seams through `src/agent/host-compat.ts`;
 * tests that drive the native runtime directly (to set up a child, to observe
 * the start spec, or to fault the release) need the same two-layout handling
 * here, because the whole suite must typecheck against every supported host.
 *
 * The layouts in question: 0.2.2 flattened `SubagentActivationSpec`, so the
 * start request fields (`prompt`, `parent`, `cwd`, `agentOptions`) sit at the
 * top level instead of inside `request`.
 *
 * @module dsh-nexus/test/support/native
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubagentActivation, SubagentRuntime } from '@deepseek-ai/dsh-subagent'

/** One start request, named the way both hosts agree on. */
export interface NativeChildStart {
  /** Native provider name, e.g. `spawn`. */
  readonly provider: string
  /** Display label for the child. */
  readonly label: string
  /** Identity the caller already reserved for the child. */
  readonly childId: SessionId
  /** The child's opening prompt. */
  readonly prompt: readonly ContentBlock[]
  /** The starting agent, the child's owner. */
  readonly parent: Agent
  /** Working directory the child runs in; omitted leaves the host default. */
  readonly cwd?: string
  /** Route the child runs on; omitted keeps the parent's. */
  readonly agentOptions?: { readonly provider?: string; readonly model?: string }
  /** Cancellation for the start itself. */
  readonly signal: AbortSignal
}

/** What the activation spec looks like once a host has decided its layout. */
type StartSpec = Parameters<SubagentRuntime['startActivation']>[0]

/**
 * Start a child through the native runtime, whichever spec layout this host uses.
 * @param subagents - the mounted native runtime.
 * @param start - the start request in the shared shape.
 * @returns the activation, so the caller can dispose exactly this child.
 */
export async function startNativeChild(
  subagents: SubagentRuntime,
  start: NativeChildStart,
): Promise<SubagentActivation> {
  const request = {
    prompt: [...start.prompt],
    parent: start.parent,
    ...(start.cwd === undefined ? {} : { cwd: start.cwd }),
    ...(start.agentOptions === undefined ? {} : { agentOptions: start.agentOptions }),
  }
  // 0.2.2 added `rootOf` and flattened the request; 0.2.1 keeps it nested.
  const flattened = typeof (subagents as unknown as { rootOf?: unknown }).rootOf === 'function'
  const spec = flattened
    ? { provider: start.provider, label: start.label, childId: start.childId, ...request }
    : { provider: start.provider, label: start.label, childId: start.childId, request }
  return subagents.startActivation({ ...spec, signal: start.signal, delivery: 'parent' } as StartSpec)
}

/**
 * Read the `agentOptions` a native start actually received.
 *
 * The native merge hides an omitted route by filling in the parent's, so a case
 * that must prove "nothing was forwarded" reads the start spec itself.
 * @param spec - the spec handed to `startActivation`.
 * @returns the forwarded route, or undefined when the caller sent none.
 */
export function agentOptionsOf(spec: unknown): unknown {
  const shaped = spec as { agentOptions?: unknown; request?: { agentOptions?: unknown } }
  return shaped.agentOptions ?? shaped.request?.agentOptions
}
