/**
 * Complete a fake `KvUnit` with the batch delete 0.2.2 made mandatory.
 *
 * The storage fakes in this repository wrap a real backend unit and forward its
 * methods. 0.2.2 added a required `KvUnit.deleteRecords(table, keys)`; 0.2.1
 * does not declare it, so the member is attached after the literal is built
 * (attaching it inside the literal would be an excess property there).
 *
 * The fake never invents semantics: it either forwards the wrapped unit's own
 * batch delete, runs an explicit one the caller needs (for example one that has
 * to join a shared write queue), or reproduces the documented per-record
 * behavior over `deleteRecord`.
 *
 * @module dsh-nexus/test/support/kv
 */

import type { KvUnit } from '@deepseek-ai/dsh-storage'

/** The batch delete 0.2.2 added to `KvUnit`. */
export type BatchDelete = (table: string, keys: readonly string[]) => Promise<void>

/** Where a fake gets its batch delete from. */
export interface BatchDeleteOptions {
  /** The wrapped real unit, when it can delete a batch itself. */
  readonly inner?: KvUnit
  /** An explicit batch delete, taking precedence over `inner`. */
  readonly batch?: BatchDelete
}

/** A fake unit as the host declares it, before the batch delete is attached. */
export type PartialKvUnit = Omit<KvUnit, 'deleteRecords'>

/**
 * Attach the batch delete to a fake unit.
 * @param unit - the fake unit, already complete for 0.2.1.
 * @param options - the batch delete to use, if any.
 * @returns the same unit, typed as `KvUnit`.
 */
export function withBatchDelete(unit: PartialKvUnit, options: BatchDeleteOptions = {}): KvUnit {
  const own = (options.inner as { deleteRecords?: BatchDelete } | undefined)?.deleteRecords
  const inner = options.inner
  const batch =
    options.batch ??
    (own === undefined || inner === undefined
      ? async (table: string, keys: readonly string[]) => {
          for (const key of keys) await unit.deleteRecord(table, key)
        }
      : (table: string, keys: readonly string[]) => own.call(inner, table, keys))
  return Object.assign(unit, { deleteRecords: batch }) as KvUnit
}
