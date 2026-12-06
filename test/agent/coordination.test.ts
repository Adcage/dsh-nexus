/**
 * Workspace path facts and managed-cleanup folding.
 *
 * These cases drive the real Node filesystem: canonicalization, junction aliases
 * and case differences are the operating system's answers, not a fixture's.
 * Nexus no longer coordinates child writers, so nothing here reserves a tree;
 * what remains is the containment test admission uses and the report fold the
 * shell controllers use.
 *
 * @module dsh-nexus/test/agent/coordination
 */

import { mkdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  canonicalDirectory,
  combineManagedCleanup,
  managedCleanupStateOf,
  scopeContains,
  type ManagedRangeUnresolved,
} from '../../src/agent/coordination.ts'
import { mountSubagentHarness, type SubagentHarness } from '../support/agent-harness.ts'

/** Project-local cache directory; no test state leaves the checkout. */
const CACHE_DIR = fileURLToPath(new URL('../../node_modules/.cache/dsh-nexus-test/', import.meta.url))

/** Harnesses a case owns, disposed after it. */
const open: { harness: SubagentHarness; extra: string[] }[] = []

afterEach(async () => {
  for (const entry of open.splice(0)) {
    await entry.harness.dispose()
    for (const path of entry.extra) await rm(path, { recursive: true, force: true })
  }
})

/** Mount a harness plus two isolated directories inside its workspace. */
async function openPaths(): Promise<{ harness: SubagentHarness; first: string; second: string; nested: string }> {
  await mkdir(CACHE_DIR, { recursive: true })
  const harness = await mountSubagentHarness()
  const first = join(harness.workspace, 'first')
  const second = join(harness.workspace, 'second')
  const nested = join(first, 'nested')
  await mkdir(nested, { recursive: true })
  await mkdir(second, { recursive: true })
  open.push({ harness, extra: [first, second] })
  return { harness, first, second, nested }
}

describe('canonical workspace paths', () => {
  it('detects identical and nested directories but not isolated siblings', () => {
    const base = process.platform === 'win32' ? 'E:\\ws\\one' : '/ws/one'
    const separator = process.platform === 'win32' ? '\\' : '/'
    expect(scopeContains(base, base)).toBe(true)
    expect(scopeContains(base, `${base}${separator}nested`)).toBe(true)
    const sibling = process.platform === 'win32' ? 'E:\\ws\\two' : '/ws/two'
    expect(scopeContains(base, sibling)).toBe(false)
    // A path that merely starts with the same characters is not inside it.
    expect(scopeContains(base, `${base}typo`)).toBe(false)
  })

  it('resolves a junction alias to the same canonical directory', async () => {
    const { harness, first } = await openPaths()
    if (process.platform !== 'win32') {
      // A plain symlink exercises the same realpath contract on other hosts.
      await symlink(first, join(harness.workspace, 'alias'), 'dir')
      expect(await canonicalDirectory(join(harness.workspace, 'alias'))).toBe(await canonicalDirectory(first))
      return
    }
    const alias = join(harness.workspace, 'alias')
    await symlink(first, alias, 'junction')
    expect(await canonicalDirectory(alias)).toBe(await canonicalDirectory(first))
  })

  it('refuses a missing directory instead of inventing a path', async () => {
    const { harness } = await openPaths()
    await expect(canonicalDirectory(join(harness.workspace, 'absent'))).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    })
  })
})

describe('managed cleanup facts', () => {
  const agent = { id: 'cleanup-agent' } as Agent
  const other = { id: 'other-agent' } as Agent

  it('folds unresolved ranges to the least proven state of that exact Agent', () => {
    const unresolved: ManagedRangeUnresolved[] = [
      { agent: other, state: 'unconfirmed', detail: 'other-agent process-1' },
      { agent, state: 'pending', detail: 'agent process-2' },
    ]
    expect(managedCleanupStateOf(unresolved, agent)).toBe('pending')
    expect(managedCleanupStateOf(unresolved, other)).toBe('unconfirmed')
    expect(managedCleanupStateOf([], agent)).toBe('clean')
    expect(
      managedCleanupStateOf([{ agent, state: 'unconfirmed', detail: 'agent terminal-1' }], agent),
    ).toBe('unconfirmed')
  })

  it('combines two facts without ever upgrading one', () => {
    expect(combineManagedCleanup('clean', 'pending')).toBe('pending')
    expect(combineManagedCleanup('pending', 'clean')).toBe('pending')
    expect(combineManagedCleanup('unconfirmed', 'pending')).toBe('unconfirmed')
    expect(combineManagedCleanup('clean', 'clean')).toBe('clean')
  })
})
