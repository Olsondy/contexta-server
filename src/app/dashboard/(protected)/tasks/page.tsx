import { redirect } from 'next/navigation'
import { GenerationTaskCenter } from '@/components/agent/generation-task-center'
import { getServerEnvironment } from '@/config/env'
import { createRequestId } from '@/lib/request-id'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminSession } from '@/modules/auth/service'
import { listSelectableContentModels } from '@/modules/content/generation/execution-model-service'
import {
  TASK_BATCH_PAGE_SIZE,
  taskCenterQuerySchema,
} from '@/modules/content/generation/task-center-presentation'
import {
  getGenerationTaskActivity,
  getGenerationTaskCenter,
} from '@/modules/content/generation/task-center-service'
import {
  getTtsBatch,
  getTtsJobDetail,
  listRecentTtsJobs,
  listTtsBatchVersions,
} from '@/modules/content/tts/admin-query'
import { getActiveTtsExecutionPreview } from '@/modules/content/tts/governance-service'

export default async function TasksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const query = taskCenterQuerySchema.parse(await searchParams)
  const session = await requireAdminSession()
  if (!hasAdminPermission(session.user.role, { content: ['read'] })) {
    redirect('/dashboard/forbidden')
  }
  const actor = {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
  const canWrite = hasAdminPermission(session.user.role, { generationConfig: ['write'] })
  // Text batches are the costly half of the page; the audio tab does not wait for them (#174).
  // The audio list is cheap, so it still loads on the text tab and switching there stays instant.
  const textActive = Boolean(query.batch) || (!query.ttsJob && query.tab === 'text')
  const ttsBatch = query.batch ? undefined : query.ttsBatch
  const [
    data,
    ttsJobs,
    requestedTtsJob,
    selectedTtsBatch,
    ttsBatchVersions,
    models,
    audioExecution,
    activity,
  ] = await Promise.all([
    textActive
      ? getGenerationTaskCenter(actor, {
          page: query.page,
          batchId: query.batch,
          search: query.search,
          status: query.status,
        })
      : null,
    listRecentTtsJobs(actor, {
      page: query.audioPage,
      search: query.audioSearch,
      status: query.audioStatus,
      trigger: query.audioTrigger,
    }),
    query.ttsJob ? getTtsJobDetail(actor, query.ttsJob, query.ttsRevision) : null,
    ttsBatch ? getTtsBatch(actor, ttsBatch) : null,
    ttsBatch
      ? listTtsBatchVersions(actor, ttsBatch, {
          page: query.ttsBatchPage,
          search: query.ttsBatchSearch,
          status: query.ttsBatchView === 'attention' ? 'failed' : 'all',
        })
      : undefined,
    canWrite ? listSelectableContentModels(actor) : [],
    hasAdminPermission(session.user.role, { content: ['update'] })
      ? getActiveTtsExecutionPreview(getServerEnvironment().APP_ENV, actor)
      : { mode: 'unavailable' as const },
    getGenerationTaskActivity(actor),
  ])
  // An open batch shows its first listed word until another word is chosen.
  const firstVersion = ttsBatchVersions?.items[0]
  const selectedTtsJob =
    requestedTtsJob ??
    (ttsBatch && firstVersion
      ? await getTtsJobDetail(
          actor,
          firstVersion.id,
          firstVersion.taskRevisionId ?? firstVersion.taskWordId ?? undefined,
        )
      : null)
  return (
    <GenerationTaskCenter
      textLoaded={Boolean(data)}
      batches={data?.batches ?? []}
      query={{ ...query, page: data?.page ?? query.page, audioPage: ttsJobs.page }}
      selectedBatch={data?.selectedBatch ?? null}
      models={models}
      total={data?.total ?? 0}
      pageSize={data?.pageSize ?? TASK_BATCH_PAGE_SIZE}
      canWrite={canWrite}
      canRetryAudio={hasAdminPermission(session.user.role, { content: ['update'] })}
      canViewTechnicalDetails={hasAdminPermission(session.user.role, {
        generationConfig: ['read'],
      })}
      canReadAudit={hasAdminPermission(session.user.role, { audit: ['read'] })}
      ttsJobs={ttsJobs.items}
      audioTotal={ttsJobs.total}
      audioPageSize={ttsJobs.pageSize}
      selectedTtsJob={selectedTtsJob}
      selectedTtsBatch={selectedTtsBatch}
      ttsBatchVersions={ttsBatchVersions}
      audioExecution={audioExecution}
      activity={activity}
    />
  )
}
