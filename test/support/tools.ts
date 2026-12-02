/**
 * Read the model-facing tool schemas a scope offers, on either host line.
 *
 * 0.2.1 and 0.2.2 expose `ToolsService.schemas()`; 0.2.3 replaced it with the
 * root registry (`getAll()` returns the definitions, which extend the same
 * schema shape). Tests only ever need `name`, `description` and `parameters`, so
 * one structural read covers both.
 *
 * @module dsh-nexus/test/support/tools
 */

/** The part of a tool schema the tests read. */
export interface ToolSchemaView {
  /** Tool name as registered. */
  readonly name: string
  /** Model-facing description, required by `ToolSchema` on every line. */
  readonly description: string
  /** JSON Schema of the arguments, required by `ToolSchema` on every line. */
  readonly parameters: Record<string, unknown>
}

/** The registry surface this adapter needs from whichever line is mounted. */
interface SchemaSource {
  schemas?: () => readonly ToolSchemaView[]
  getAll?: () => readonly ToolSchemaView[]
}

/**
 * List the tool schemas a tool service offers.
 * @param source - `ctx.tools` (or `ctx.get('tools')`), which may be absent.
 * @returns the visible schemas, or an empty list when no service is mounted.
 */
export function toolSchemas(source: unknown): readonly ToolSchemaView[] {
  if (source === undefined || source === null) return []
  const tools = source as SchemaSource
  if (typeof tools.schemas === 'function') return tools.schemas()
  if (typeof tools.getAll === 'function') return tools.getAll()
  return []
}
