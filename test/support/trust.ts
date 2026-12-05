/**
 * A Connection stand-in for the console route suites.
 *
 * The real decision belongs to the deployment's Connection service; these tests
 * cover two things only: that the route asks it, and that the rest of the
 * console contract is unchanged. The default policy mirrors what the real fence
 * does for a loopback GUI, so unrelated cases need no per-test setup.
 *
 * @module dsh-nexus/test/support/trust
 */

import type { Context } from '@deepseek-ai/cordis'

/** One browser-trust decision the route asked for. */
export interface TrustRequest {
  readonly headers: Record<string, string | string[] | undefined>
}

/** The stub's observable surface. */
export interface TrustStub {
  /** Authorities the route was asked about, in order (Host header). */
  readonly asked: readonly string[]
  /** Change the policy after mounting. */
  setPolicy(policy: (request: TrustRequest) => 401 | 403 | undefined): void
}

/** Loopback authority plus a same-authority Origin, mirroring the real fence's shape. */
function loopbackPolicy(request: TrustRequest): 401 | 403 | undefined {
  const host = request.headers.host
  if (typeof host !== 'string') return 403
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  const local = hostname === 'localhost' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname) || hostname === '::1'
  if (!local) return 403
  if (request.headers['sec-fetch-site'] === 'cross-site') return 403
  const origin = request.headers.origin
  if (origin === undefined) return undefined
  try {
    return new URL(String(origin)).host === String(host) ? undefined : 403
  } catch {
    return 403
  }
}

/**
 * Provide a `connection` service that records what the route asked.
 * @param ctx - context to provide the service on.
 * @param policy - decision function; defaults to admitting loopback authorities only.
 * @returns the observable stub.
 */
export function mountTrustStub(ctx: Context, policy = loopbackPolicy): TrustStub {
  const asked: string[] = []
  let decide = policy
  ctx.provide('connection', {
    requestRejection(request: TrustRequest): 401 | 403 | undefined {
      asked.push(String(request.headers.host ?? ''))
      return decide(request)
    },
  })
  return { asked, setPolicy: (next) => { decide = next } }
}

export { loopbackPolicy }
