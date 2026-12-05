/**
 * The console's own JSON contract: bounded body, UTF-8, per-instance write
 * secret. Browser trust belongs to the deployment's Connection service and is
 * exercised through the routes suite, not by re-deciding it here.
 *
 * @module dsh-nexus/test/http/guards
 */
import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import { describe, expect, it } from 'vitest'
import { guardConsoleWrite, HTTP_BODY_MAX_BYTES, HttpError, readConsoleJson, singleHeader } from '../../src/http/guards.ts'

/** Minimal Node request stand-in: headers, raw header pairs and a body stream. */
function fakeRequest(options: {
  body?: Buffer | Buffer[]
  headers?: Record<string, string>
  rawHeaders?: string[]
} = {}): IncomingMessage {
  const request = new EventEmitter() as unknown as IncomingMessage & { destroyed: boolean; aborted: boolean }
  request.headers = options.headers ?? {}
  const raw: string[] = options.rawHeaders ?? Object.entries(options.headers ?? {}).flatMap(([name, value]) => [name, value])
  Object.defineProperty(request, 'rawHeaders', { value: raw })
  Object.defineProperty(request, 'pause', { value: () => undefined })
  request.destroyed = false
  request.aborted = false
  const chunks = options.body === undefined ? [] : Array.isArray(options.body) ? options.body : [options.body]
  // Emit on the next tick so the reader's listeners are attached first.
  process.nextTick(() => {
    for (const chunk of chunks) request.emit('data', chunk)
    request.emit('end')
  })
  return request
}

const token = 'a'.repeat(64)
describe('console write contract', () => {
  it('requires the instance secret and JSON UTF-8', () => {
    const ok = fakeRequest({ headers: { 'content-type': 'application/json', 'x-nexus-csrf': token } })
    expect(() => guardConsoleWrite(ok, token)).not.toThrow()
    expect(() => guardConsoleWrite(fakeRequest({ headers: { 'content-type': 'application/json' } }), token))
      .toThrow(expect.objectContaining({ status: 403, code: 'INVALID_CSRF' }))
    expect(() => guardConsoleWrite(fakeRequest({ headers: { 'content-type': 'text/plain', 'x-nexus-csrf': token } }), token))
      .toThrow(expect.objectContaining({ status: 415 }))
    expect(() => guardConsoleWrite(fakeRequest({ headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', 'x-nexus-csrf': token } }), token))
      .toThrow(expect.objectContaining({ status: 415 }))
  })

  it('refuses a duplicated sensitive header instead of picking one', () => {
    const duplicated = fakeRequest({ rawHeaders: ['host', 'a', 'Host', 'b'], headers: { host: 'a' } })
    expect(() => singleHeader(duplicated, 'host')).toThrow(expect.objectContaining({ status: 403 }))
  })
})

describe('console request body', () => {
  it('decodes one JSON body', async () => {
    const body = Buffer.from(JSON.stringify({ value: 1 }))
    await expect(readConsoleJson(fakeRequest({ body, headers: { 'content-length': String(body.length) } }), new AbortController().signal))
      .resolves.toEqual({ value: 1 })
  })

  it('refuses an oversized, malformed or non-UTF-8 body', async () => {
    const big = Buffer.alloc(HTTP_BODY_MAX_BYTES + 1, 0x20)
    await expect(readConsoleJson(fakeRequest({ body: big }), new AbortController().signal))
      .rejects.toMatchObject({ status: 413 })
    await expect(readConsoleJson(fakeRequest({ body: Buffer.from('{') }), new AbortController().signal))
      .rejects.toMatchObject({ status: 400 })
    await expect(readConsoleJson(fakeRequest({ body: Buffer.from([0xff, 0xfe]) }), new AbortController().signal))
      .rejects.toMatchObject({ status: 400 })
  })

  it('refuses a body that arrives after the API started closing', async () => {
    const controller = new AbortController()
    const reading = readConsoleJson(fakeRequest({ body: Buffer.from('{}') }), controller.signal)
    controller.abort()
    await expect(reading).rejects.toBeInstanceOf(HttpError)
  })
})
