/**
 * Workspace path facts shared by the child and shell surfaces.
 *
 * Nexus does not serialize child writers. The host already decides how many
 * children a tree may run (`maxActiveSubagents`, delegation depth) and fences
 * what each one can write (the sandbox policy the filesystem, bash and terminal
 * families enforce). A plugin-level "one writer per granted workspace" rule was
 * stricter than the host, shared by every Nexus session in the deployment, and
 * could not be released once its bookkeeping lost the native activation — so it
 * is gone (see `docs/plans/2026-12-06-drop-child-write-scope-design.md`).
 *
 * What remains here are the two facts Nexus really needs:
 *
 * - canonical directory comparison, so "is this child inside the workspace its
 *   session can write" is answered against the filesystem's own spelling;
 * - the managed-range cleanup fact, which reports whether an Agent's shell
 *   processes and terminals are provably gone. That fact is a report, never a
 *   gate on other sessions' delegation.
 *
 * @module dsh-nexus/agent/coordination
 */

import { realpath } from 'node:fs/promises'
import { sep } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { NexusError } from '../runtime/errors.ts'

/**
 * What a host controller can prove about one Agent's managed ranges:
 * `clean` when every range is confirmed gone, `pending` while a start is still
 * in flight, and `unconfirmed` when a range was never proven empty.
 */
export type ManagedCleanupState = 'clean' | 'pending' | 'unconfirmed'

/** Host-only exact-Agent managed-resource facts. */
export interface ManagedResourceFacts {
  /**
   * The cleanup fact for one exact Agent.
   * @param agent - the Agent whose managed ranges are queried.
   * @returns what the host can prove about those ranges.
   */
  cleanupOf(agent: Agent): ManagedCleanupState
}

/** One managed range a host controller cannot prove cleaned. */
export interface ManagedRangeUnresolved {
  /** Exact Agent that owns the range. */
  readonly agent: Agent
  /** A start still in flight (`pending`), or a range/failed start without proof. */
  readonly state: 'pending' | 'unconfirmed'
  /** Short identifier for the report, e.g. the resource id and the reason. */
  readonly detail: string
}

/**
 * Fold one Agent's unresolved ranges into its cleanup fact.
 * @param unresolved - every range the controller cannot prove cleaned.
 * @param agent - the Agent to answer for.
 * @returns `unconfirmed` over `pending` over `clean`.
 */
export function managedCleanupStateOf(
  unresolved: readonly ManagedRangeUnresolved[],
  agent: Agent,
): ManagedCleanupState {
  let state: ManagedCleanupState = 'clean'
  for (const entry of unresolved) {
    if (entry.agent !== agent) continue
    if (entry.state === 'unconfirmed') return 'unconfirmed'
    state = 'pending'
  }
  return state
}

/**
 * Combine two facts about one Agent, keeping the least proven one.
 * @param left - one controller's fact.
 * @param right - another controller's fact.
 * @returns `unconfirmed` over `pending` over `clean`.
 */
export function combineManagedCleanup(left: ManagedCleanupState, right: ManagedCleanupState): ManagedCleanupState {
  return CLEANUP_RANK[left] >= CLEANUP_RANK[right] ? left : right
}

/** Ordering that makes "least proven" a comparison. */
const CLEANUP_RANK: Readonly<Record<ManagedCleanupState, number>> = Object.freeze({
  clean: 0,
  pending: 1,
  unconfirmed: 2,
})

/**
 * Canonicalize a directory: resolve junctions, symlinks and real case so two
 * spellings of one tree compare equal.
 * @param path - absolute directory the model or a caller supplied.
 * @returns the canonical absolute directory.
 * @throws NexusError `INVALID_ARGUMENT` when the directory does not resolve.
 */
export async function canonicalDirectory(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    throw new NexusError(
      'INVALID_ARGUMENT',
      `"${path}" is not an existing directory that can be used as a child workspace`,
      { cause: error },
    )
  }
}

/**
 * Comparison key for one canonical directory. Windows compares paths without
 * case; every other platform treats case as significant.
 * @param path - canonical absolute directory.
 * @returns the key two directory paths are compared by.
 */
export function directoryKey(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

/**
 * Whether one canonical directory is the other or lives inside it.
 * @param root - canonical directory treated as the containing workspace.
 * @param candidate - canonical directory tested against it.
 * @returns true when `candidate` is `root` or below it.
 */
export function scopeContains(root: string, candidate: string): boolean {
  const container = directoryKey(root)
  const inner = directoryKey(candidate)
  if (container === inner) return true
  const prefix = container.endsWith(sep) ? container : `${container}${sep}`
  return inner.startsWith(prefix)
}
