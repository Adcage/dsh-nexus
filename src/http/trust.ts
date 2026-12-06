/**
 * How the console route learns who may call it.
 *
 * Two host generations answer this differently, and neither answer is "write
 * your own loopback check":
 *
 * - **Through 0.2.2** the WebServer has no authorizer at all: a named route sees
 *   every request, so the deployment's Connection service answers
 *   `requestRejection(request) → 401 | 403 | undefined`.
 * - **From 0.2.3** every request passes `webServer.authorize()` first, which
 *   dispatches `webserver/authorize`; the Connection hook applies the
 *   Host/Origin fence there and `auth: 'anonymous'` skips only the credential
 *   check. Our handler therefore runs *after* the deployment fenced it, and
 *   calling `admit` again is both redundant and fragile — `admit` reaches
 *   `connection.authentication` internally, and a Cordis service call binds
 *   that lookup to our context, so it throws `... without inject` unless the
 *   whole chain is declared.
 *
 * The selection is a capability probe on those two published facts, never a
 * version check. When neither exists the route still registers and refuses each
 * request with a named 503: an earlier build returned early here, the panel
 * answered 404, and activation still reported success.
 *
 * @module dsh-nexus/http/trust
 */

/** What the deployment answered for one browser request. */
export type TrustDecision = 401 | 403 | 503 | undefined

/** Headers the gate is allowed to read; a Node request supplies them verbatim. */
export type RequestHeaders = Record<string, string | string[] | undefined>

/** The one question this module asks of the Connection service. */
export interface TrustGate {
  decide(headers: RequestHeaders): TrustDecision
}

/** How this deployment admits a request to the console route. */
export type TrustSelection =
  /** The WebServer already ran its authorizer (and its fence) for this route. */
  | { readonly hostFenced: true }
  /** The handler must ask the Connection service itself. */
  | { readonly hostFenced: false; readonly gate: TrustGate }

/** The published facts a host may present. */
interface HostShapes {
  /** WebServer capability: an authorizer runs before any named route. */
  readonly authorize?: unknown
  /** Connection capability: side-effect-free admission decision. */
  readonly requestRejection?: (request: { headers: RequestHeaders }) => 401 | 403 | undefined
}

/**
 * Pick the decision this deployment publishes.
 * @param webServer - the deployment's WebServer service.
 * @param connection - the deployment's Connection service.
 * @returns the selection, or undefined when this build cannot read either.
 */
export function selectTrust(webServer: unknown, connection: unknown): TrustSelection | undefined {
  const server = webServer as HostShapes | undefined
  if (server !== null && typeof server === 'object' && typeof server.authorize === 'function') {
    return { hostFenced: true }
  }
  const service = connection as HostShapes | undefined
  if (service !== null && typeof service === 'object' && typeof service.requestRejection === 'function') {
    const decide = service.requestRejection.bind(service)
    return { hostFenced: false, gate: { decide: (headers) => decide({ headers }) } }
  }
  return undefined
}
