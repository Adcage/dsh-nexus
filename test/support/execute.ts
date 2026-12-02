/**
 * Run one registered tool through `ctx.tools.execute` on either host line.
 *
 * 0.2.1 runs exactly one call — `ToolExecutionInput` in, `ToolExecutionResult`
 * out. 0.2.2 runs a batch — `ToolBatchInput` in, a `results` array out — and the
 * model-visible call block carries the arguments as a JSON string.
 *
 * Both hosts read their own fields and ignore the rest, so one request carries
 * both shapes and the answer's shape decides how it is unwrapped. Nothing here
 * probes the registry: `schemas()` survived into 0.2.2 with a different
 * signature, so a capability guess is the one thing that cannot be trusted.
 *
 * The cast is deliberate: the repository compiles against one host's types at a
 * time, while the runtime it drives may be the other line.
 *
 * @module dsh-nexus/test/support/execute
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'

/** One tool call, as a test wants it run. */
export interface ExecuteRequest {
  /** Call id correlating the result; unique within a test. */
  readonly callId: ToolCallId
  /** Registered tool name. */
  readonly name: string
  /** Parsed arguments; the tool validates them itself. */
  readonly arguments: unknown
  /** Agent the call runs on behalf of. */
  readonly agent?: Agent
  /** Caller-owned cancellation. */
  readonly signal: AbortSignal
}

/** The registry surface this adapter needs from whichever line is mounted. */
interface ExecuteSurface {
  execute(input: unknown): Promise<unknown>
}

/** The 0.2.2 batch output. */
interface BatchOutput {
  readonly results: readonly {
    readonly callId: ToolCallId
    readonly result: ToolExecutionResult
  }[]
}

/**
 * Run one tool call and return its single result.
 * @param ctx - context carrying the mounted tool registry.
 * @param request - the call to run.
 * @returns the tool's result, unwrapped from the batch shape when the host uses it.
 * @throws Error when a batch comes back without a result for the call.
 */
export async function executeOnce(ctx: Context, request: ExecuteRequest): Promise<ToolExecutionResult> {
  const tools = ctx.tools as unknown as ExecuteSurface
  const agent = request.agent === undefined ? {} : { agent: request.agent }
  const input = {
    // 0.2.2 reads this.
    calls: [
      {
        type: 'tool-call' as const,
        id: request.callId,
        name: request.name,
        arguments: JSON.stringify(request.arguments ?? {}),
      },
    ],
    // 0.2.1 reads these.
    callId: request.callId,
    name: request.name,
    arguments: request.arguments,
    ...agent,
    signal: request.signal,
  }
  const output = await tools.execute(input)
  const batch = output as Partial<BatchOutput>
  if (!Array.isArray(batch.results)) return output as ToolExecutionResult
  const first = batch.results[0]
  if (first === undefined) {
    throw new Error(`tool "${request.name}" returned ${batch.results.length} results for one call`)
  }
  return first.result
}
