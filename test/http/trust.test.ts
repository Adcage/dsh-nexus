/**
 * How the console route learns who may call it, on each host generation.
 *
 * The contract case reads the INSTALLED packages, so every matrix line checks
 * the facts that line really ships. A version-number guess would have said "same
 * major, same API" while 0.2.3 moved admission from `requestRejection` into
 * `webServer.authorize()`.
 *
 * @module dsh-nexus/test/http/trust
 */

import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { selectTrust } from '../../src/http/trust.ts'

const require = createRequire(import.meta.url)

describe('trust selection', () => {
  it('relies on the WebServer authorizer where the host runs one', () => {
    const selection = selectTrust({ authorize: () => undefined }, { requestRejection: () => 403 })
    // The authorizer runs before the handler and applies the fence itself, so a
    // second in-handler decision would only duplicate it.
    expect(selection).toEqual({ hostFenced: true })
  })

  it('asks the Connection service where the host has no authorizer', () => {
    const selection = selectTrust({}, { requestRejection: (request: unknown) => {
      expect(request).toEqual({ headers: { host: 'a' } })
      return 403
    } })
    expect(selection?.hostFenced).toBe(false)
    expect(selection !== undefined && !selection.hostFenced && selection.gate.decide({ host: 'a' })).toBe(403)
  })

  it('reports no decision when the deployment publishes neither fact', () => {
    expect(selectTrust({}, { createPeer: () => ({}) })).toBeUndefined()
    expect(selectTrust(undefined, undefined)).toBeUndefined()
  })
})

describe('the installed host contract', () => {
  it('publishes one of the two admission facts this plugin reads', () => {
    const server = require('@deepseek-ai/dsh-host-webserver') as { default?: { prototype: unknown } }
    const web = (server.default ?? server) as { prototype: unknown }
    const authorizer = typeof (web.prototype as Record<string, unknown>).authorize === 'function'
    const connection = require(require.resolve('@deepseek-ai/dsh-client-connection')) as {
      HostConnectionService?: { prototype: unknown }
    }
    const service = connection.HostConnectionService
    expect(service, 'the host must export HostConnectionService').toBeDefined()
    const rejects = typeof (service!.prototype as Record<string, unknown>).requestRejection === 'function'
    expect(authorizer || rejects, 'the host must run its own authorizer or publish requestRejection').toBe(true)
  })
})
