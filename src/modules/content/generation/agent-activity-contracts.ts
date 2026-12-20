import { z } from 'zod'

export const agentToolNames = [
  'understand_request',
  'get_content_standard',
  'list_content_capabilities',
  'get_scheme_context',
  'validate_scheme_draft',
  'create_scheme_proposal',
  'list_wordbooks',
  'get_wordbook_summary',
  'get_content_statistics',
  'list_tasks',
  'get_task_summary',
] as const
export type AgentToolName = (typeof agentToolNames)[number]

/** Steps the service adds to a Turn's public process after the model has answered. */
export const agentServiceStepKeys = ['record_requirements', 'next_step'] as const
export type AgentServiceStepKey = (typeof agentServiceStepKeys)[number]

/** Every key a public process step may carry: a model tool or a service step. */
export const agentActivityKeys = [...agentToolNames, ...agentServiceStepKeys] as const
export type AgentActivityKey = (typeof agentActivityKeys)[number]

/**
 * Steps operators see in a Turn's process. Background reads and the model's own draft checks stay
 * in the Turn trace only: the service finalizes requirements and reports them as its own steps.
 */
/** One public process step as persisted, streamed and shown; the same shape everywhere. */
export const agentActivityShape = {
  tool: z.enum(agentActivityKeys),
  status: z.enum(['started', 'completed', 'failed']),
  /** The step's title, such as 理解要求. */
  summary: z.string().trim().min(1).max(500),
  /** What the step found or decided, in one line. */
  result: z.string().trim().min(1).max(500).optional(),
  /** Supporting lines under the result: requirement points, matched wordbooks, recorded facts. */
  points: z.array(z.string().trim().min(1).max(300)).max(12).optional(),
  callId: z.string().trim().min(1).max(160).optional(),
  sequence: z.number().int().positive().optional(),
  offsetMs: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
}

export type AgentActivity = z.infer<z.ZodObject<typeof agentActivityShape>>

export const publicAgentActivityKeys: ReadonlySet<string> = new Set<AgentActivityKey>([
  'understand_request',
  'list_wordbooks',
  'get_wordbook_summary',
  'get_content_statistics',
  'list_tasks',
  'get_task_summary',
  'record_requirements',
  'next_step',
])
