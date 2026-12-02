/** Read-only, effective-scope registration facts; never resolve backend readiness. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-terminal'
import type {} from '@deepseek-ai/dsh-web'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-llm'
import type { ConsoleBackendRegistration, ConsoleCapabilities } from '../protocol.ts'

function inspectService<T>(
  resolve: () => T | undefined,
  enumerate?: (service: T) => readonly string[],
): ConsoleBackendRegistration {
  let service: T | undefined
  try { service = resolve() } catch {
    return { service: 'unknown', backends: { state: 'unknown', names: null }, readiness: 'unverified' }
  }
  if (service === undefined) {
    return { service: 'absent', backends: { state: 'absent', names: [] }, readiness: 'unverified' }
  }
  const uninspectable: ConsoleBackendRegistration = {
    service: 'present', backends: { state: 'unknown', names: null }, readiness: 'unverified',
  }
  if (enumerate === undefined) return uninspectable
  try {
    const names = enumerate(service)
    // A foreign implementation must not smuggle objects/configuration through
    // the public names contract, or make a failed inspection look like absence.
    if (!Array.isArray(names) || !names.every((name) => typeof name === 'string')) return uninspectable
    return { service: 'present', backends: { state: names.length === 0 ? 'absent' : 'registered', names: [...names] }, readiness: 'unverified' }
  } catch { return uninspectable }
}

/** Synchronous route ids only; initial console load never interrogates adapters. */
export function inspectModelProviders(ctx: Context): readonly string[] {
  try { return ctx.get('llm')?.listProviders().map((provider) => provider.id) ?? [] } catch { return [] }
}

/** Advisory, lazy model ids owned by one HTTP registration. Same-provider calls
 * join the underlying adapter operation, even after a caller's 1.5s wait ends:
 * the SDK cannot cancel listModels. Only adapter settlement releases the entry.
 * Never forward adapter metadata or errors; completed results are not cached. */
export function createModelInspector(ctx: Context): (provider: string) => Promise<readonly string[]> {
  const inFlight = new Map<string, Promise<readonly string[]>>()
  return async (provider) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const llm = ctx.get('llm')
      if (llm === undefined) return []
      let lookup = inFlight.get(provider)
      if (lookup === undefined) {
        lookup = Promise.resolve().then(() => llm.listModels(provider))
          .then((models) => models.map((model) => model.id))
          .catch(() => [])
          .finally(() => { inFlight.delete(provider) })
        inFlight.set(provider, lookup)
      }
      return await Promise.race([
        lookup,
        new Promise<readonly string[]>((resolve) => { timer = setTimeout(() => resolve([]), 1500) }),
      ])
    } catch { return [] } finally { clearTimeout(timer) }
  }
}

/** Subagent provider names observed on the live registration scope.
 *
 * 0.2.1 enumerates providers directly (`list()`); 0.2.2 dropped the enumeration
 * and publishes `subagent/provider-added` / `subagent/provider-removed` instead,
 * so the names are accumulated from those events while the routes live. */
export interface SubagentProviderRegistry {
  /** Names this scope observed, in registration order. */
  names(): readonly string[]
}

/**
 * Track provider registrations on the scope the routes are registered on.
 * @param ctx - the registration context.
 * @returns a live view of the names seen so far.
 */
export function createSubagentProviderRegistry(ctx: Context): SubagentProviderRegistry {
  const names = new Set<string>()
  // 0.2.1 has neither event; subscribing through a structural shape keeps one
  // source compiling against both hosts and is inert where they are not emitted.
  const bus = ctx as unknown as { on(event: string, listener: (payload: unknown) => void): () => void }
  ctx.effect(() => {
    const stopAdded = bus.on('subagent/provider-added', (provider) => {
      const name = (provider as { name?: unknown }).name
      if (typeof name === 'string') names.add(name)
    })
    const stopRemoved = bus.on('subagent/provider-removed', (name) => {
      if (typeof name === 'string') names.delete(name)
    })
    return () => { stopAdded(); stopRemoved() }
  })
  return { names: () => [...names] }
}

/** Registered provider names on either supported host line.
 *
 * The enumeration is preferred where it exists. Otherwise the names observed
 * through the provider events are reported, and only when nothing has been
 * observed yet do the in-process names Nexus itself resolves stand in, so a card
 * read before a late registration still names the delegation paths. */
function inspectSubagentProviders(
  service: { list?(): readonly string[]; getProvider(name: string): unknown },
  registry: SubagentProviderRegistry,
): readonly string[] {
  const listed = service.list?.()
  if (listed !== undefined) return listed
  const observed = registry.names()
  if (observed.length > 0) return observed
  return ['spawn', 'fork'].filter((name) => service.getProvider(name) !== undefined)
}

/** Re-read optional public registries on each guarded request. ctx.get does not
 * require the optional service to activate the host or expose private fields. */
export function inspectBackendRegistrations(
  ctx: Context,
  subagentProviders: SubagentProviderRegistry,
): ConsoleCapabilities['backendRegistrations'] {
  return {
    scope: 'effective-http-context',
    terminal: inspectService(() => ctx.get('terminals'), (service) => service.listBackends()),
    // WebRuntime exposes search/fetch execution, not public provider enumeration.
    // Calling execution/available() or reading provider/config maps is not inspection.
    web: inspectService(() => ctx.get('web')),
    internalAgent: inspectService(() => ctx.get('subagents'), (service) => inspectSubagentProviders(service, subagentProviders)),
  }
}
