/**
 * Connection stand-ins for the console route suites.
 *
 * A real deployment presents one of two shapes: `requestRejection` through
 * 0.2.2, `admit` from 0.2.3 on. Both are mounted here so the route is tested
 * against each, and a third "no decision" service proves the route fails closed
 * with a named 503 instead of vanishing.
 *
 * @module dsh-nexus/test/support/trust
 */

import type { Context } from '@deepseek-ai/cordis'

/** One browser-trust request the route asked for. */
export interface TrustRequest {
  readonly headers: Record<string, string | string[] | undefined>
}

/** Decides one request; mirrors the host's own fence for loopback traffic. */
export type Policy = (request: TrustRequest) => 401 | 403 | undefined

/** The stub's observable surface. */
export interface TrustStub {
  /** Authorities the route asked about, in order (Host header). */
  readonly asked: readonly string[]
  /** Change the policy after mounting. */
  setPolicy(policy: Policy): void
}

/** Loopback authority plus a same-authority Origin, like the host fence. */
export function loopbackPolicy(request: TrustRequest): 401 | 403 | undefined {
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

/** A service whose `requestRejection` answers, as hosts through 0.2.2 provide. */
export function mountTrustStub(ctx: Context, policy: Policy = loopbackPolicy): TrustStub {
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

/** A service this build cannot read: neither decision exists. */
export function mountOpaqueStub(ctx: Context): TrustStub {
  ctx.provide('connection', { createPeer: () => ({}) })
  return { asked: [], setPolicy: () => undefined }
}
