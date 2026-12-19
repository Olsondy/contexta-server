'use client'

import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport } from 'ai'
import { Archive, MessageSquarePlus, MessageSquareText, PanelRight, X } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import {
  applySchemeProposalAction,
  archiveSchemeConversationAction,
  getConversationTurnSettlementAction,
  rejectSchemeProposalAction,
  submitClarificationAnswersAction,
} from '@/app/dashboard/(protected)/content-plans/actions'
import { AgentClarificationAnswers } from '@/components/agent/agent-clarification-answers'
import { AgentClarificationCard } from '@/components/agent/agent-clarification-card'
import { clarificationAnswerRecords } from '@/components/agent/agent-clarification-history'
import { AgentComposer } from '@/components/agent/agent-composer'
import {
  clearAgentHandoffDraft,
  readAgentHandoffDraft,
  saveAgentHandoffDraft,
} from '@/components/agent/agent-handoff-draft'
import { createAgentInkSession } from '@/components/agent/agent-ink-reveal'
import { AgentMessage } from '@/components/agent/agent-message'
import { AgentProposalCard } from '@/components/agent/agent-proposal-card'
import { AgentQueryResult } from '@/components/agent/agent-query-result'
import { AgentResponse } from '@/components/agent/agent-response'
import { agentTransportErrorMessage } from '@/components/agent/agent-transport-error'
import {
  persistedActivityGroups,
  persistedCompletedStages,
  persistedQueryResults,
  persistedTerminalStages,
  readingOrderMessages,
} from '@/components/agent/agent-turn-history'
import { waitForAgentTurnSettlement } from '@/components/agent/agent-turn-stop'
import { AgentTurnTracePanel } from '@/components/agent/agent-turn-trace-panel'
import { AgentWordRecommendation } from '@/components/agent/agent-word-recommendation'
import { AssistantAvatar } from '@/components/agent/assistant-avatar'
import { assistantAvatarForTurn } from '@/components/agent/avatar/state'
import { ConversationArtifactPanel } from '@/components/agent/conversation-artifact-panel'
import { conversationModelLabel } from '@/components/agent/conversation-model-label'
import {
  type ConversationTurnNavigationItem,
  ConversationTurnNavigator,
  conversationTurnAnchorId,
} from '@/components/agent/conversation-turn-navigator'
import { useAgentReplyReveal } from '@/components/agent/use-agent-reply-reveal'
import { useConversationScroll } from '@/components/agent/use-conversation-scroll'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsMobile } from '@/hooks/use-mobile'
import { randomUuid } from '@/lib/client-uuid'
import { formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { adminFetch } from '@/modules/auth/admin-fetch'
import { agentClarificationQuestionSetSchema } from '@/modules/content/generation/agent-contracts'
import {
  agentConversationIdHeader,
  type ContextaAgentUIMessage,
} from '@/modules/content/generation/agent-runtime'
import type { AgentTurnStage } from '@/modules/content/generation/agent-turn-presentation'
import { purposeScopeKey } from '@/modules/content/generation/learning-purpose'
import { presentContentOperationsResponse } from '@/modules/content/generation/operator-presentation'
import type { SchemeClarificationQuestionSet } from '@/modules/content/generation/scheme-agent-service'
import {
  recommendationIsConfirmed,
  wordRecommendationSchema,
} from '@/modules/content/generation/word-recommendation'
import type {
  SchemeWorkbenchApprovedSchemeDto,
  SchemeWorkbenchDto,
} from '@/modules/content/generation/workbench-service'

function hrefFor(
  input: {
    schemeId?: string | null
    conversationId?: string | null
    newConversation?: boolean
  } = {},
) {
  const query = new URLSearchParams()
  if (input.schemeId) query.set('schemeId', input.schemeId)
  if (input.conversationId) query.set('conversationId', input.conversationId)
  if (input.newConversation) query.set('new', '1')
  const value = query.toString()
  return value ? `/dashboard/content-plans?${value}` : '/dashboard/content-plans'
}

function schemeArtifactTitle(
  scheme: SchemeWorkbenchApprovedSchemeDto,
  objectiveSequence: number | undefined,
) {
  if (scheme.title !== '内容生成方案' || !objectiveSequence) return scheme.title
  return `${scheme.title} · ${String(objectiveSequence).padStart(2, '0')}`
}

function ConversationSchemeArtifacts({
  schemes,
  objectiveSequences,
  onOpen,
  selectedSchemeId,
}: {
  schemes: SchemeWorkbenchApprovedSchemeDto[]
  objectiveSequences: Map<string, number>
  onOpen: (schemeId: string, trigger: HTMLButtonElement) => void
  selectedSchemeId: string | null
}) {
  if (schemes.length === 0) return null
  return (
    <section
      className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden"
      aria-label="当前会话已生成的方案"
    >
      <span className="shrink-0 text-sm font-medium text-muted-foreground">
        已生成{schemes.length}个方案
      </span>
      <nav
        className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto overscroll-x-contain px-0.5 py-1 [-ms-overflow-style:none] scrollbar-none [&::-webkit-scrollbar]:hidden"
        aria-label="查看当前会话的方案产物"
      >
        {schemes.map((scheme) => {
          const title = schemeArtifactTitle(scheme, objectiveSequences.get(scheme.objectiveId))
          const selected = selectedSchemeId === scheme.id
          return (
            <Button
              key={scheme.id}
              type="button"
              variant="navigation"
              size="sm"
              className="max-w-64 shrink-0"
              title={`查看方案产物：${title}`}
              aria-label={`查看方案产物：${title}`}
              aria-pressed={selected}
              aria-controls="conversation-artifact-panel"
              onClick={(event) => onOpen(scheme.id, event.currentTarget)}
            >
              <span className="min-w-0 truncate">{title}</span>
            </Button>
          )
        })}
      </nav>
    </section>
  )
}

function latestQuestionSet(data: SchemeWorkbenchDto): SchemeClarificationQuestionSet | undefined {
  const foregroundObjective = [...data.objectives]
    .reverse()
    .find((objective) =>
      ['understanding', 'clarifying', 'awaiting_confirmation'].includes(objective.status),
    )
  let pending: SchemeClarificationQuestionSet | undefined
  for (const message of data.messages) {
    if (foregroundObjective && message.objectiveId !== foregroundObjective.id) continue
    if (message.kind === 'clarification' && message.role === 'assistant') {
      const parsed = agentClarificationQuestionSetSchema.safeParse(message.structuredContent)
      if (parsed.success) pending = parsed.data
      continue
    }
    if (message.kind === 'text' && message.role === 'user' && pending) {
      pending = undefined
      continue
    }
    if (
      message.kind === 'clarification' &&
      message.role === 'user' &&
      message.structuredContent?.questionSetId === pending?.questionSetId
    ) {
      pending = undefined
      continue
    }
    if (message.kind === 'proposal_reference') pending = undefined
  }
  return pending
}

/**
 * The model a conversation's composer starts on: the one its latest Turn used, else the one the
 * operator used most recently anywhere, else the first selectable model.
 */
export function preferredTurnModelVersionId(
  data: Pick<SchemeWorkbenchDto, 'models' | 'messages' | 'lastUsedModelVersionId'>,
): string {
  const selectable = (id: string | null | undefined): id is string =>
    Boolean(id) && data.models.some((model) => model.modelVersionId === id)
  const conversationModel = [...data.messages]
    .reverse()
    .map((message) => message.modelSelection?.modelVersionId)
    .find(selectable)
  if (conversationModel) return conversationModel
  if (selectable(data.lastUsedModelVersionId)) return data.lastUsedModelVersionId
  return data.models[0]?.modelVersionId ?? ''
}

/** Reads the follow-up Turn a chat request carries in its body, if any. */
function continuationRequest(
  body: Record<string, unknown> | undefined,
): { answerMessageId: string; turnId: string } | null {
  const continuation = body?.continuation
  if (!continuation || typeof continuation !== 'object') return null
  const { answerMessageId, turnId } = continuation as Record<string, unknown>
  return typeof answerMessageId === 'string' && typeof turnId === 'string'
    ? { answerMessageId, turnId }
    : null
}

export function AgentWorkbench({
  data,
  focusSchemeId,
  focusTurnId,
  focusStepId,
  draftOwnerId,
}: {
  data: SchemeWorkbenchDto
  focusSchemeId?: string
  focusTurnId?: string
  focusStepId?: string
  draftOwnerId?: string
}) {
  const router = useRouter()
  const conversationId = data.selectedConversation?.id
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const messageScrollRef = useRef<HTMLDivElement>(null)
  const readingLaneRef = useRef<HTMLDivElement>(null)
  const messageCanvasRef = useRef<HTMLElement>(null)
  const artifactTriggerRef = useRef<HTMLButtonElement | null>(null)
  const artifactPanelToggleRef = useRef<HTMLButtonElement | null>(null)
  const createdConversationIdRef = useRef<string | null>(null)
  const activeTurnRef = useRef<{
    id: string
    headersReady: Promise<void>
    resolveHeaders: () => void
  } | null>(null)
  const stopRequestedRef = useRef(false)
  const stopWaitRef = useRef<AbortController | null>(null)
  const [stopState, setStopState] = useState<'stopping' | 'unconfirmed' | null>(null)
  useEffect(() => {
    setStopState(null)
    stopRequestedRef.current = false
    return () => {
      stopWaitRef.current?.abort(new Error(`Left conversation ${conversationId ?? 'draft'}`))
      stopWaitRef.current = null
    }
  }, [conversationId])

  const [presentationTurn, setPresentationTurn] = useState<{
    id: string
    conversationId?: string
    createdConversationId?: string
  } | null>(null)
  useEffect(() => {
    setPresentationTurn((turn) =>
      turn &&
      turn.conversationId !== conversationId &&
      (!turn.createdConversationId || turn.createdConversationId !== conversationId)
        ? null
        : turn,
    )
  }, [conversationId])

  const [composer, setComposer] = useState('')
  const [queuedMessage, setQueuedMessage] = useState<string | null>(null)
  const handoffConversationRef = useRef<string | null>(null)
  // The text stays in this tab until explicitly sent. Refreshes never create Turns.
  // biome-ignore lint/correctness/useExhaustiveDependencies: load only when entering a conversation, never overwrite edits on a data refresh
  useEffect(() => {
    const leavingHandoff = handoffConversationRef.current !== null
    handoffConversationRef.current = null
    if (leavingHandoff) setComposer('')
    if (!draftOwnerId || !conversationId || !data.canWrite) return
    try {
      if (data.messages.length > 0) {
        clearAgentHandoffDraft(sessionStorage, draftOwnerId, conversationId)
        return
      }
      const draft = readAgentHandoffDraft(sessionStorage, draftOwnerId, conversationId)
      if (draft !== null) {
        handoffConversationRef.current = conversationId
        setComposer(draft)
        composerRef.current?.focus()
      }
    } catch {
      setActionError('无法读取带入文本，请返回词本重新带入，或直接输入要求。')
    }
  }, [conversationId, draftOwnerId])

  function updateComposer(value: string) {
    setComposer(value)
    if (!draftOwnerId || !conversationId || handoffConversationRef.current !== conversationId)
      return
    try {
      saveAgentHandoffDraft(sessionStorage, draftOwnerId, conversationId, value)
    } catch {
      setActionError('待发送文本未能保存在此标签页，刷新前请先复制文本。')
    }
  }
  const [modelVersionId, setModelVersionId] = useState(() => preferredTurnModelVersionId(data))
  const [actionPending, startAction] = useTransition()
  const [actionKey, setActionKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string>()
  const [activeView, setActiveView] = useState<'chat' | 'trace'>(
    focusTurnId || focusStepId ? 'trace' : 'chat',
  )
  const pauseConversationFollowing = useConversationScroll({
    conversationId,
    visible: activeView === 'chat',
    viewportRef: messageScrollRef,
    contentRef: readingLaneRef,
  })
  useEffect(() => {
    if (activeView !== 'chat') return
    const scroll = messageScrollRef.current
    const canvas = messageCanvasRef.current
    const lane = readingLaneRef.current
    if (!scroll || !canvas || !lane) return
    function alignReadingLane() {
      if (!scroll || !canvas || !lane) return
      const gutter = Math.max(
        0,
        lane.getBoundingClientRect().left - scroll.getBoundingClientRect().left,
      )
      canvas.style.setProperty('--agent-minimap-gutter', `${gutter}px`)
      canvas.dataset.minimapSpace = gutter >= 144 ? 'roomy' : 'compact'
      canvas.style.setProperty(
        '--agent-scrollbar-width',
        `${Math.max(0, scroll.offsetWidth - scroll.clientWidth)}px`,
      )
      canvas.style.setProperty(
        '--agent-message-viewport-height',
        `${Math.max(0, scroll.clientHeight - 32)}px`,
      )
    }
    alignReadingLane()
    const observer = new ResizeObserver(alignReadingLane)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [activeView])
  const [selectedArtifactSchemeId, setSelectedArtifactSchemeId] = useState<string | null>(
    focusSchemeId ?? null,
  )
  const transport = useMemo(
    () =>
      new DefaultChatTransport<ContextaAgentUIMessage>({
        api: '/dashboard/content-plans/stream',
        fetch: async (input, init) => {
          const turn = activeTurnRef.current
          try {
            const response = await adminFetch(input, init)
            const createdConversationId = response.headers.get(agentConversationIdHeader)
            if (createdConversationId && activeTurnRef.current === turn) {
              createdConversationIdRef.current = createdConversationId
            }
            return response
          } finally {
            turn?.resolveHeaders()
          }
        },
        prepareSendMessagesRequest: ({ messages, body }) => {
          const continuation = continuationRequest(body)
          if (continuation) {
            // A follow-up Turn after clarification answers sends no operator text.
            return {
              body: {
                conversationId,
                mode: 'content_operations',
                messageId: continuation.turnId,
                idempotencyKey: continuation.turnId,
                modelVersionId,
                continuation: { answerMessageId: continuation.answerMessageId },
              },
            }
          }
          const latest = messages.at(-1)
          const text =
            latest?.parts
              .filter(
                (part): part is Extract<(typeof latest.parts)[number], { type: 'text' }> =>
                  part.type === 'text',
              )
              .map((part) => part.text)
              .join('') ?? ''
          return {
            body: {
              conversationId,
              mode: 'content_operations',
              messageId: latest?.id,
              idempotencyKey: latest?.id,
              modelVersionId,
              text,
            },
          }
        },
      }),
    [conversationId, modelVersionId],
  )
  const chat = useChat<ContextaAgentUIMessage>({
    id: conversationId ?? 'scheme-design-draft',
    transport,
    onFinish: () => {
      if (stopRequestedRef.current) return
      const createdConversationId = createdConversationIdRef.current
      if (createdConversationId) {
        setPresentationTurn((turn) => (turn ? { ...turn, createdConversationId } : turn))
        createdConversationIdRef.current = null
        router.replace(hrefFor({ conversationId: createdConversationId }))
        return
      }
      router.refresh()
    },
    onError: () => {
      if (stopRequestedRef.current) return
      const createdConversationId = createdConversationIdRef.current
      if (createdConversationId) {
        setPresentationTurn((turn) => (turn ? { ...turn, createdConversationId } : turn))
        createdConversationIdRef.current = null
        router.replace(hrefFor({ conversationId: createdConversationId }))
        return
      }
      router.refresh()
    },
  })
  // RSC history can arrive before useChat clears its cached stream in the effect below.
  // Prefer the saved row immediately; the locally started Turn keeps its reveal cursor separately.
  const [continuationTurn, setContinuationTurn] = useState<{
    answerMessageId: string
    turnId: string
    started: boolean
  } | null>(null)
  const streamedTurnId =
    [...chat.messages].reverse().find((message) => message.role === 'user')?.id ??
    continuationTurn?.turnId
  const streamIsSaved = Boolean(
    streamedTurnId &&
      data.messages.some(
        (message) =>
          message.role === 'assistant' &&
          message.kind === 'text' &&
          message.idempotencyKey === `assistant:${streamedTurnId}`,
      ),
  )
  const liveMessages = useMemo(
    () => (streamIsSaved ? [] : chat.messages),
    [streamIsSaved, chat.messages],
  )
  const [artifactPanelOpen, setArtifactPanelOpen] = useState(Boolean(focusSchemeId))
  const [mobileConversationsOpen, setMobileConversationsOpen] = useState(false)
  const isMobile = useIsMobile()
  useEffect(() => {
    if (!isMobile) setMobileConversationsOpen(false)
  }, [isMobile])
  const activityGroups = useMemo(() => persistedActivityGroups(data.messages), [data.messages])
  const completedStages = useMemo(() => persistedCompletedStages(data.messages), [data.messages])
  const terminalStages = useMemo(() => persistedTerminalStages(data.agentTurns), [data.agentTurns])
  const queryResults = useMemo(() => persistedQueryResults(data.messages), [data.messages])
  const orderedMessages = useMemo(() => readingOrderMessages(data.messages), [data.messages])
  const clarificationAnswers = useMemo(
    () => clarificationAnswerRecords(data.messages),
    [data.messages],
  )
  const persistedTail = data.messages.at(-1)?.id
  // biome-ignore lint/correctness/useExhaustiveDependencies: database tail is the recovery boundary
  useEffect(() => chat.setMessages([]), [persistedTail, conversationId, chat.setMessages])
  // A manual pick lasts until the operator leaves the conversation.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a conversation switch resets it
  useEffect(() => setModelVersionId(preferredTurnModelVersionId(data)), [conversationId])
  useEffect(() => {
    if (!data.models.some((model) => model.modelVersionId === modelVersionId)) {
      setModelVersionId(preferredTurnModelVersionId(data))
    }
  }, [data, modelVersionId])
  // biome-ignore lint/correctness/useExhaustiveDependencies: selected Conversation resets the local subview
  useEffect(() => {
    setActiveView(focusTurnId || focusStepId ? 'trace' : 'chat')
    setSelectedArtifactSchemeId(focusSchemeId ?? null)
    setArtifactPanelOpen(Boolean(focusSchemeId))
    setMobileConversationsOpen(false)
  }, [conversationId, focusSchemeId, focusTurnId, focusStepId])
  useEffect(() => {
    if (!conversationId) return
    createdConversationIdRef.current = null
  }, [conversationId])
  const questionSet = latestQuestionSet(data)
  const chatBusy = stopState !== null || chat.status === 'submitted' || chat.status === 'streaming'
  const presentedTurnId =
    presentationTurn &&
    (presentationTurn.conversationId === conversationId ||
      (Boolean(presentationTurn.createdConversationId) &&
        presentationTurn.createdConversationId === conversationId))
      ? presentationTurn.id
      : undefined
  const savedReply = presentedTurnId
    ? data.messages.find(
        (message) =>
          message.role === 'assistant' &&
          message.kind === 'text' &&
          message.idempotencyKey === `assistant:${presentedTurnId}`,
      )
    : undefined
  const liveReply =
    presentedTurnId && streamedTurnId === presentedTurnId
      ? [...chat.messages].reverse().find((message) => message.role === 'assistant')
      : undefined
  const liveReplyStage = liveReply?.parts
    .flatMap((part) => (part.type === 'data-stage' ? [part.data] : []))
    .at(-1)
  const replyStage =
    (savedReply
      ? (completedStages.get(savedReply.id) ?? terminalStages.get(savedReply.id))
      : undefined) ?? liveReplyStage
  const replyText = presentContentOperationsResponse(
    savedReply?.content ??
      liveReply?.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('') ??
      '',
  )
  const replyIsQuery = Boolean(
    (savedReply && queryResults.has(savedReply.id)) ||
      liveReply?.parts.some((part) => part.type === 'data-queryResult'),
  )
  const replyInk = useMemo(
    () => (presentedTurnId ? createAgentInkSession() : undefined),
    [presentedTurnId],
  )
  const replyReveal = useAgentReplyReveal({
    turnId: presentedTurnId,
    text: replyText,
    receiving: chatBusy && !savedReply,
    immediate: Boolean(
      stopState ||
        chat.error ||
        replyIsQuery ||
        replyStage?.phase === 'failed' ||
        replyStage?.phase === 'interrupted',
    ),
    feedbackMs:
      replyStage?.phase === 'completed' && replyStage.intervention !== 'none' ? 1200 : 2200,
  })
  const presentationStage: AgentTurnStage | undefined =
    replyReveal.pending && (replyStage?.phase === 'completed' || replyStage?.phase === 'composing')
      ? { ...replyStage, phase: 'composing' }
      : replyStage
  const awaitingStructuredClarification =
    questionSet?.schemaVersion === 'scheme-clarification.v5' && !chatBusy
  const selectedTurnModel = data.models.find((model) => model.modelVersionId === modelVersionId)
  const persistedAssistantModelLabels = useMemo(() => {
    const labels = new Map<string, string>()
    let turnModelLabel: string | undefined
    for (const message of data.messages) {
      // A follow-up Turn after clarification answers runs on the model recorded with them.
      const startsTurn =
        message.role === 'user' &&
        (message.kind === 'text' || (message.kind === 'clarification' && message.modelSelection))
      if (startsTurn) {
        const selectableModel = data.models.find(
          (model) => model.modelVersionId === message.modelSelection?.modelVersionId,
        )
        const turnModelName = selectableModel?.modelDisplayName ?? message.modelSelection?.model
        turnModelLabel = turnModelName ? conversationModelLabel(turnModelName) : undefined
        continue
      }
      if (message.role === 'assistant' && message.kind === 'text' && turnModelLabel) {
        labels.set(message.id, turnModelLabel)
      }
    }
    return labels
  }, [data.messages, data.models])
  const conversationIsEmpty = data.messages.length === 0 && liveMessages.length === 0
  const showQuickSuggestions = conversationIsEmpty && !composer.trim()
  const objectiveSequences = useMemo(
    () => new Map(data.objectives.map((objective) => [objective.id, objective.sequence])),
    [data.objectives],
  )
  const conversationSchemes = useMemo(
    () =>
      data.schemes
        .filter((scheme) => scheme.conversationId === conversationId)
        .sort((left, right) => left.approvedAt.localeCompare(right.approvedAt)),
    [conversationId, data.schemes],
  )
  const selectedArtifactScheme =
    conversationSchemes.find((scheme) => scheme.id === selectedArtifactSchemeId) ??
    conversationSchemes.at(-1) ??
    null
  const conversationTurns = useMemo<ConversationTurnNavigationItem[]>(() => {
    const persisted = data.messages.flatMap((message): ConversationTurnNavigationItem[] => {
      if (message.role !== 'user' || message.kind !== 'text') return []
      const text = message.content?.trim()
      return text ? [{ id: message.id, text }] : []
    })
    const streaming = liveMessages.flatMap((message) => {
      if (message.role !== 'user') return []
      const text = message.parts
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('')
        .trim()
      return text ? [{ id: message.id, text }] : []
    })
    return [...persisted, ...streaming]
  }, [liveMessages, data.messages])

  const quickSuggestions = [
    {
      label: '设置题型配比',
      prompt: '我想设置题型配比，请根据当前需求给出可选项。',
    },
    {
      label: '约束阅读篇幅',
      prompt: '我想约束阅读语境篇幅，请先给出适合当前需求的候选范围。',
    },
    {
      label: '查询内容统计',
      prompt: '查询当前基础词条、内容版本和词本成员的状态统计。',
    },
  ]

  function runAction(
    key: string,
    operation: () => Promise<{
      error?: string
      success?: string
      schemeId?: string
      batchId?: string
      conversationId?: string
      clearConversation?: boolean
      continueFromMessageId?: string
    }>,
  ) {
    setActionKey(key)
    setActionError(undefined)
    startAction(async () => {
      const result = await operation()
      setActionKey(null)
      if (result.error) {
        setActionError(result.error)
        toast.error(result.error)
        return
      }
      if (result.success) toast.success(result.success)
      if (result.continueFromMessageId) {
        // The action already revalidated the history; refreshing again could clear the stream.
        setContinuationTurn({
          answerMessageId: result.continueFromMessageId,
          turnId: randomUuid(),
          started: false,
        })
        return
      }
      if (result.clearConversation) router.push(hrefFor())
      else if (result.conversationId)
        router.push(hrefFor({ conversationId: result.conversationId }))
      else if (result.schemeId) {
        setSelectedArtifactSchemeId(result.schemeId)
        router.refresh()
      } else router.refresh()
    })
  }

  async function stopReply() {
    const turn = activeTurnRef.current
    if (!turn || stopWaitRef.current) return
    stopRequestedRef.current = true
    const controller = new AbortController()
    stopWaitRef.current = controller
    setStopState('stopping')
    withdrawQueuedMessage()
    try {
      // Give a new conversation's response header a bounded chance to arrive before aborting.
      if (!conversationId && !createdConversationIdRef.current) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          turn.headersReady,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 2_000)
          }),
        ])
        clearTimeout(timer)
      }
      if (controller.signal.aborted) return
      await chat.stop()
      const recoveredConversationId = await waitForAgentTurnSettlement(
        () =>
          getConversationTurnSettlementAction({
            turnId: turn.id,
            ...(conversationId ? { conversationId } : {}),
          }),
        controller.signal,
      )
      if (controller.signal.aborted) return
      setStopState(null)
      stopRequestedRef.current = false
      createdConversationIdRef.current = null
      if (recoveredConversationId !== conversationId) {
        router.replace(hrefFor({ conversationId: recoveredConversationId }))
      } else {
        router.refresh()
      }
    } catch {
      if (!controller.signal.aborted) setStopState('unconfirmed')
    } finally {
      if (stopWaitRef.current === controller) stopWaitRef.current = null
    }
  }

  /** Clears the text carried over from a wordbook once it leaves the input; false keeps it there. */
  function releaseHandoffDraft(): boolean {
    if (!draftOwnerId || !conversationId || handoffConversationRef.current !== conversationId)
      return true
    try {
      clearAgentHandoffDraft(sessionStorage, draftOwnerId, conversationId)
    } catch {
      setActionError('未能清除待发送文本，请允许站点存储后再发送。')
      return false
    }
    handoffConversationRef.current = null
    return true
  }

  function sendMessage() {
    if (!modelVersionId || !composer.trim() || chatBusy) return
    const text = composer.trim()
    if (!releaseHandoffDraft()) return
    setComposer('')
    startTurn(text)
  }

  /** Holds the next message while a reply is running; it is sent once that reply is saved. */
  function queueMessage() {
    const text = composer.trim()
    if (!text || !chatBusy || stopState !== null) return
    if (!releaseHandoffDraft()) return
    setQueuedMessage((current) => (current ? `${current}\n${text}` : text))
    setComposer('')
  }

  function withdrawQueuedMessage() {
    if (queuedMessage === null) return
    setComposer((current) => (current.trim() ? `${queuedMessage}\n${current}` : queuedMessage))
    setQueuedMessage(null)
    composerRef.current?.focus()
  }

  function startTurn(text: string) {
    let resolveHeaders = () => {}
    const headersReady = new Promise<void>((resolve) => {
      resolveHeaders = resolve
    })
    const id = randomUuid()
    setPresentationTurn({ id, conversationId })
    activeTurnRef.current = { id, headersReady, resolveHeaders }
    stopRequestedRef.current = false
    void chat.sendMessage({
      id,
      role: 'user',
      parts: [{ type: 'text', text }],
    })
  }

  // Starts the follow-up Turn once the saved answers are part of the rendered history, so the
  // history refresh that clears cached streams has already happened.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the saved tail decides when to start
  useEffect(() => {
    if (!continuationTurn || continuationTurn.started || chatBusy) return
    if (persistedTail !== continuationTurn.answerMessageId || !modelVersionId) return
    setContinuationTurn({ ...continuationTurn, started: true })
    let resolveHeaders = () => {}
    const headersReady = new Promise<void>((resolve) => {
      resolveHeaders = resolve
    })
    setPresentationTurn({ id: continuationTurn.turnId, conversationId })
    activeTurnRef.current = { id: continuationTurn.turnId, headersReady, resolveHeaders }
    stopRequestedRef.current = false
    void chat.sendMessage(undefined, {
      body: {
        continuation: {
          answerMessageId: continuationTurn.answerMessageId,
          turnId: continuationTurn.turnId,
        },
      },
    })
  }, [continuationTurn, persistedTail])
  // biome-ignore lint/correctness/useExhaustiveDependencies: a conversation switch drops the follow-up
  useEffect(() => setContinuationTurn(null), [conversationId])

  // A queued message is never sent into another conversation: switching hands it back to the input.
  // The first message of a new conversation moves from the draft to its saved id and keeps its queue.
  const queuedConversationRef = useRef(conversationId)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a conversation switch releases the queue
  useEffect(() => {
    const previous = queuedConversationRef.current
    queuedConversationRef.current = conversationId
    if (previous !== undefined && previous !== conversationId) withdrawQueuedMessage()
  }, [conversationId])

  // Sends the queued message once the running reply is saved. A failed or interrupted reply, or one
  // that ends in a clarification card, hands the text back to the input instead.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the reply's saved state decides when to send
  useEffect(() => {
    if (queuedMessage === null || chatBusy || actionPending) return
    const failed =
      Boolean(chat.error) || replyStage?.phase === 'failed' || replyStage?.phase === 'interrupted'
    if (!failed && !savedReply) return
    if (failed || awaitingStructuredClarification || !modelVersionId || !data.canWrite) {
      withdrawQueuedMessage()
      return
    }
    const text = queuedMessage
    setQueuedMessage(null)
    startTurn(text)
  }, [queuedMessage, chatBusy, actionPending, chat.error, replyStage?.phase, savedReply])

  function beginNewConversation() {
    if (!data.canWrite || chatBusy) return
    setMobileConversationsOpen(false)
    if (!conversationId) {
      setActiveView('chat')
      composerRef.current?.focus()
      return
    }
    setComposer('')
    setActionError(undefined)
    setActiveView('chat')
    createdConversationIdRef.current = null
    chat.setMessages([])
    router.push(hrefFor({ newConversation: true }))
  }

  function openArtifact(schemeId: string, trigger: HTMLButtonElement) {
    artifactTriggerRef.current = trigger
    setActiveView('chat')
    setSelectedArtifactSchemeId(schemeId)
    setArtifactPanelOpen(true)
  }

  function toggleArtifact(trigger: HTMLButtonElement) {
    if (artifactPanelOpen) {
      closeArtifact()
      return
    }
    artifactTriggerRef.current = trigger
    setArtifactPanelOpen(true)
  }

  function closeArtifact() {
    setArtifactPanelOpen(false)
    requestAnimationFrame(() => {
      const trigger = artifactTriggerRef.current?.isConnected
        ? artifactTriggerRef.current
        : artifactPanelToggleRef.current
      if (trigger?.isConnected) trigger.focus()
    })
  }

  const currentObjective = [...data.objectives]
    .reverse()
    .find((objective) =>
      ['understanding', 'clarifying', 'awaiting_confirmation'].includes(objective.status),
    )
  const conversationListContent = (headingId: string) => (
    <>
      <div className="flex min-h-16 shrink-0 items-center justify-between px-5 py-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 id={headingId} className="text-sm font-semibold">
            会话
          </h2>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {data.conversations.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-lg"
                  className="text-muted-foreground"
                  disabled={!data.canWrite || actionPending || chatBusy}
                  aria-label="新建会话"
                  onClick={beginNewConversation}
                />
              }
            >
              <MessageSquarePlus aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent side="bottom">新建会话</TooltipContent>
          </Tooltip>
          {headingId === 'mobile-conversation-list-heading' ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              aria-label="关闭会话列表"
              onClick={() => setMobileConversationsOpen(false)}
            >
              <X aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
        <nav className="grid gap-1" aria-labelledby={headingId}>
          {!data.selectedConversation ? (
            <div
              aria-current="page"
              className="w-full rounded-md bg-accent-muted px-2.5 py-3 text-left font-semibold text-accent-muted-foreground"
            >
              <span className="block truncate text-sm font-medium">新会话</span>
              <span className="mt-1 block truncate text-sm text-accent-muted-foreground/80">
                发送首条消息后保存
              </span>
            </div>
          ) : null}
          {data.conversations.map((conversation) => (
            <button
              key={conversation.id}
              type="button"
              aria-current={conversation.id === conversationId ? 'page' : undefined}
              className={cn(
                'group/conversation w-full rounded-md px-2.5 py-3 text-left outline-none transition-colors hover:bg-accent-muted hover:text-accent-muted-foreground active:bg-accent-muted active:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
                conversation.id === conversationId &&
                  'bg-accent-muted text-accent-muted-foreground',
              )}
              onClick={() => {
                setMobileConversationsOpen(false)
                router.push(hrefFor({ conversationId: conversation.id }))
              }}
            >
              <span
                className={cn(
                  'block truncate text-sm font-medium',
                  conversation.id === conversationId && 'font-semibold',
                )}
              >
                {conversation.title}
              </span>
              <span
                className={cn(
                  'mt-1 block truncate text-sm group-hover/conversation:text-accent-muted-foreground/80 group-active/conversation:text-accent-muted-foreground/80',
                  conversation.id === conversationId
                    ? 'text-accent-muted-foreground/80'
                    : 'text-muted-foreground',
                )}
              >
                更新于{' '}
                <time className="tabular-nums" dateTime={conversation.updatedAt}>
                  {formatDateTime(conversation.updatedAt)}
                </time>
              </span>
            </button>
          ))}
        </nav>
      </div>
    </>
  )
  return (
    <div
      data-slot="admin-page"
      data-page="content-plans"
      data-layout="workspace"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card"
    >
      <h1 className="sr-only">内容运营助手</h1>
      <div className="min-h-0 min-w-0 flex-1">
        <div className="grid h-full min-h-0 min-w-0 grid-rows-1 overflow-hidden md:grid-cols-[13.125rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)] 2xl:grid-cols-[16.25rem_minmax(0,1fr)]">
          <aside className="hidden min-h-0 flex-col bg-muted/70 md:flex" aria-label="会话列表">
            {conversationListContent('conversation-list-heading')}
          </aside>
          <Sheet
            open={mobileConversationsOpen && isMobile}
            onOpenChange={setMobileConversationsOpen}
          >
            <SheetContent
              side="left"
              className="min-h-0 overflow-hidden w-full max-w-72 gap-0 bg-muted p-0 md:hidden"
              showCloseButton={false}
            >
              <SheetTitle className="sr-only">会话列表</SheetTitle>
              {conversationListContent('mobile-conversation-list-heading')}
            </SheetContent>
          </Sheet>

          <div
            className={cn(
              'grid min-h-0 min-w-0',
              conversationId && artifactPanelOpen
                ? 'grid-rows-1 xl:grid-cols-[minmax(0,1fr)_24rem]'
                : 'grid-rows-1',
            )}
          >
            <main
              ref={messageCanvasRef}
              className="@container/chat group/chat-canvas flex min-h-0 min-w-0 flex-col bg-card [--agent-scrollbar-width:0px]"
              aria-label="内容运营助手对话"
            >
              <Tabs
                value={activeView}
                onValueChange={(value) => setActiveView(value as 'chat' | 'trace')}
                className="min-h-0 flex-1 gap-0 overflow-hidden"
              >
                <header
                  className={cn(
                    'shrink-0 px-4 md:px-8 xl:px-10',
                    conversationTurns.length > 1 && '@3xl/chat:px-12',
                  )}
                >
                  <div className="pr-(--agent-scrollbar-width)">
                    <div className="mx-auto w-full max-w-220">
                      <div className="flex min-h-16 items-center gap-1.5">
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-lg"
                                className="md:hidden"
                                aria-label="打开会话列表"
                                onClick={() => setMobileConversationsOpen(true)}
                              />
                            }
                          >
                            <MessageSquareText aria-hidden="true" />
                          </TooltipTrigger>
                          <TooltipContent side="bottom">打开会话列表</TooltipContent>
                        </Tooltip>
                        <TabsList
                          aria-label="会话视图"
                          variant="line"
                          motion="slide"
                          className="mr-auto gap-4 px-0"
                        >
                          <TabsTrigger value="chat">对话</TabsTrigger>
                          <TabsTrigger value="trace">轨迹</TabsTrigger>
                        </TabsList>
                        {data.selectedConversation ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-lg"
                                  className="text-muted-foreground"
                                  disabled={!data.canWrite || actionPending || chatBusy}
                                  aria-label="归档当前会话"
                                  onClick={() =>
                                    runAction('archive-conversation', () =>
                                      archiveSchemeConversationAction(
                                        data.selectedConversation?.id ?? '',
                                      ),
                                    )
                                  }
                                />
                              }
                            >
                              <Archive aria-hidden="true" />
                            </TooltipTrigger>
                            <TooltipContent side="bottom">归档当前会话</TooltipContent>
                          </Tooltip>
                        ) : null}
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-lg"
                                className="text-muted-foreground"
                                ref={artifactPanelToggleRef}
                                disabled={!conversationId}
                                aria-label={artifactPanelOpen ? '收起产物面板' : '展开产物面板'}
                                aria-expanded={artifactPanelOpen}
                                aria-controls="conversation-artifact-panel"
                                onClick={(event) => toggleArtifact(event.currentTarget)}
                              />
                            }
                          >
                            <PanelRight aria-hidden="true" />
                          </TooltipTrigger>
                          <TooltipContent side="bottom">
                            {artifactPanelOpen ? '收起产物面板' : '展开产物面板'}
                          </TooltipContent>
                        </Tooltip>
                      </div>
                      {conversationSchemes.length > 0 ? (
                        <div className="pb-3">
                          <ConversationSchemeArtifacts
                            schemes={conversationSchemes}
                            objectiveSequences={objectiveSequences}
                            onOpen={openArtifact}
                            selectedSchemeId={
                              artifactPanelOpen ? (selectedArtifactScheme?.id ?? null) : null
                            }
                          />
                        </div>
                      ) : null}
                    </div>
                  </div>
                </header>
                <TabsContent
                  value="chat"
                  motion="slide"
                  className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                >
                  <div
                    ref={messageScrollRef}
                    className={cn(
                      'min-h-0 min-w-0 flex-1 overflow-y-scroll overscroll-contain px-4 pt-5 pb-8 md:px-8 xl:px-10',
                      conversationTurns.length > 1 && '@3xl/chat:px-12',
                    )}
                    aria-live="polite"
                  >
                    <div ref={readingLaneRef} className="relative mx-auto w-full max-w-220">
                      <div className="pointer-events-none absolute inset-y-0 left-[calc((var(--agent-minimap-gutter)+3rem)/-2)] hidden w-12 group-data-[minimap-space=roomy]/chat-canvas:block">
                        <ConversationTurnNavigator
                          turns={conversationTurns}
                          scrollContainerRef={messageScrollRef}
                          onNavigate={pauseConversationFollowing}
                        />
                      </div>
                      <div className="grid w-full gap-7 md:gap-9">
                        {conversationIsEmpty ? (
                          <div className="mx-auto flex min-h-[48svh] w-full max-w-2xl flex-col items-center justify-center py-6 text-center">
                            <AssistantAvatar size={72} animated followPointer className="mb-4" />
                            <p className="text-base text-muted-foreground">描述你的内容需求</p>
                          </div>
                        ) : null}
                        {orderedMessages.map((message) => {
                          const process = activityGroups.get(message.id)
                          if (message.kind === 'activity') {
                            return process ? (
                              <AgentMessage
                                key={message.id}
                                messageRole="assistant"
                                createdAt={message.createdAt}
                                activity={process}
                              />
                            ) : null
                          }
                          if (message.kind === 'proposal_reference') {
                            const proposal = data.proposals.find(
                              (candidate) => candidate.id === message.structuredContent?.proposalId,
                            )
                            const approvedScheme = conversationSchemes.find(
                              (scheme) => scheme.proposalId === proposal?.id,
                            )
                            const sourceModelMessage = [...data.messages]
                              .reverse()
                              .find(
                                (candidate) =>
                                  candidate.objectiveId === proposal?.objectiveId &&
                                  candidate.sequence < message.sequence &&
                                  candidate.role === 'user' &&
                                  candidate.kind === 'text' &&
                                  candidate.modelSelection,
                              )
                            const sourceModelVersionId =
                              typeof proposal?.inputSummary.sourceModelVersionId === 'string'
                                ? proposal.inputSummary.sourceModelVersionId
                                : (sourceModelMessage?.modelSelection?.modelVersionId ?? null)
                            return proposal ? (
                              <AgentProposalCard
                                key={message.id}
                                proposal={proposal}
                                canWrite={data.canWrite}
                                canApprove={data.canApprove}
                                executionModels={data.executionModels}
                                sourceModelVersionId={sourceModelVersionId}
                                audioOptions={data.audioOptions}
                                productionCandidates={data.productionCandidates}
                                pending={actionPending && actionKey === `proposal:${proposal.id}`}
                                approvedTitle={
                                  approvedScheme
                                    ? schemeArtifactTitle(
                                        approvedScheme,
                                        objectiveSequences.get(approvedScheme.objectiveId),
                                      )
                                    : undefined
                                }
                                approvedSchemeId={approvedScheme?.id}
                                onOpenArtifact={openArtifact}
                                onApply={(execution) =>
                                  runAction(`proposal:${proposal.id}`, () =>
                                    applySchemeProposalAction({
                                      proposalId: proposal.id,
                                      expectedContentHash: proposal.contentHash,
                                      expectedTargetVersion:
                                        proposal.expectedTargetVersion ?? undefined,
                                      ...execution,
                                    }),
                                  )
                                }
                                onReject={() =>
                                  runAction(`proposal:${proposal.id}`, () =>
                                    rejectSchemeProposalAction(proposal.id),
                                  )
                                }
                              />
                            ) : null
                          }
                          if (message.kind === 'clarification') {
                            const answerEntries = clarificationAnswers.get(message.id)
                            if (answerEntries) {
                              return (
                                <AgentClarificationAnswers
                                  key={message.id}
                                  entries={answerEntries}
                                />
                              )
                            }
                            const recommendation = wordRecommendationSchema.safeParse(
                              message.structuredContent,
                            )
                            if (!recommendation.success || message.role !== 'assistant') return null
                            // Each purpose has its own recommendation and confirmed word list.
                            const purpose = recommendation.data.purpose
                            const scopeKey = purposeScopeKey(purpose)
                            const latest = !data.messages.some((candidate) => {
                              if (
                                candidate.objectiveId !== message.objectiveId ||
                                candidate.sequence <= message.sequence
                              ) {
                                return false
                              }
                              const later = wordRecommendationSchema.safeParse(
                                candidate.structuredContent,
                              )
                              return (
                                later.success && purposeScopeKey(later.data.purpose) === scopeKey
                              )
                            })
                            const targetWords = data.facts.find(
                              (fact) =>
                                fact.objectiveId === message.objectiveId &&
                                fact.factId === 'targetWords' &&
                                fact.scopeKey === scopeKey &&
                                fact.state === 'confirmed',
                            )?.value
                            const awaitingConfirmation =
                              latest &&
                              currentObjective?.id === message.objectiveId &&
                              !recommendationIsConfirmed(recommendation.data.words, targetWords)
                            return (
                              <AgentWordRecommendation
                                key={message.id}
                                purpose={purpose}
                                words={recommendation.data.words}
                                unregisteredWords={recommendation.data.unregisteredWords}
                                awaitingConfirmation={awaitingConfirmation}
                                active={data.canWrite && awaitingConfirmation}
                                pending={chatBusy || actionPending}
                                onAdopt={() => {
                                  if (!modelVersionId || chatBusy) return
                                  const id = randomUuid()
                                  setPresentationTurn({ id, conversationId })
                                  void chat.sendMessage({
                                    id,
                                    role: 'user',
                                    parts: [
                                      {
                                        type: 'text',
                                        text: `我确认“${purpose}”采用刚才推荐词表中的全部 ${recommendation.data.words.length} 个词。不要替换或增加单词，其他内容要求保持不变。`,
                                      },
                                    ],
                                  })
                                }}
                                onAdjust={(words) => {
                                  updateComposer(
                                    words.length
                                      ? `请替换“${purpose}”推荐词表中的 ${words.join('、')}，保留其他单词和总数。替换方向：`
                                      : `请调整“${purpose}”的推荐词表，调整方向：`,
                                  )
                                  composerRef.current?.focus()
                                }}
                              />
                            )
                          }
                          const role = message.role === 'user' ? 'user' : 'assistant'
                          const rawContent = message.content ?? undefined
                          const queryResult = queryResults.get(message.id)
                          const historicalStage =
                            completedStages.get(message.id) ?? terminalStages.get(message.id)
                          const presenting = message.id === savedReply?.id && replyReveal.active
                          const displayedContent =
                            role === 'assistant' && rawContent
                              ? presentContentOperationsResponse(rawContent)
                              : rawContent
                          return (
                            <AgentMessage
                              key={message.id}
                              messageRole={role}
                              createdAt={message.createdAt}
                              modelLabel={persistedAssistantModelLabels.get(message.id)}
                              copyText={
                                presenting && replyReveal.pending ? undefined : displayedContent
                              }
                              activity={role === 'assistant' ? process : undefined}
                              stage={
                                presenting
                                  ? presentationStage
                                  : role === 'assistant'
                                    ? historicalStage
                                    : undefined
                              }
                              stageLive={presenting}
                              pending={presenting && replyReveal.pending}
                              avatar={
                                presenting
                                  ? assistantAvatarForTurn({
                                      stage: presentationStage,
                                      current: true,
                                      busy: replyReveal.pending,
                                    })
                                  : undefined
                              }
                              anchorId={
                                role === 'user' ? conversationTurnAnchorId(message.id) : undefined
                              }
                            >
                              {queryResult ? (
                                <AgentQueryResult result={queryResult} />
                              ) : (
                                <AgentResponse
                                  format={role === 'assistant' ? 'markdown' : 'text'}
                                  interrupted={historicalStage?.phase === 'interrupted'}
                                  streaming={presenting && replyReveal.pending}
                                  ink={presenting ? replyInk : undefined}
                                  className={role === 'user' ? 'text-inherit' : undefined}
                                >
                                  {presenting ? replyReveal.text : displayedContent}
                                </AgentResponse>
                              )}
                            </AgentMessage>
                          )
                        })}
                        {liveMessages.map((message) => {
                          const role = message.role === 'user' ? 'user' : 'assistant'
                          const activities = message.parts.flatMap((part) =>
                            part.type === 'data-activity' ? [part.data] : [],
                          )
                          const presenting = message.id === liveReply?.id && replyReveal.active
                          const stage = presenting
                            ? presentationStage
                            : message.parts
                                .flatMap((part) => (part.type === 'data-stage' ? [part.data] : []))
                                .at(-1)
                          const queryResult = message.parts
                            .flatMap((part) =>
                              part.type === 'data-queryResult' ? [part.data] : [],
                            )
                            .at(-1)
                          const text = message.parts
                            .flatMap((part) => (part.type === 'text' ? [part.text] : []))
                            .join('')
                          const messageBusy =
                            (chatBusy && message.id === liveMessages.at(-1)?.id) ||
                            (presenting && replyReveal.pending)
                          const displayedText = presenting
                            ? replyReveal.text
                            : role === 'assistant'
                              ? presentContentOperationsResponse(text)
                              : text
                          return (
                            <AgentMessage
                              key={message.id}
                              messageRole={role}
                              anchorId={
                                role === 'user' ? conversationTurnAnchorId(message.id) : undefined
                              }
                              copyText={
                                role === 'assistant' && messageBusy
                                  ? undefined
                                  : displayedText || undefined
                              }
                              modelLabel={
                                role === 'assistant' && selectedTurnModel
                                  ? conversationModelLabel(selectedTurnModel.modelDisplayName)
                                  : undefined
                              }
                              activity={
                                role === 'assistant' && stage?.phase === 'acting'
                                  ? { activities, busy: true }
                                  : role === 'assistant' && activities.length > 0
                                    ? { activities, busy: false }
                                    : role === 'assistant' && !stage && messageBusy
                                      ? { activities, busy: true }
                                      : undefined
                              }
                              stage={role === 'assistant' ? stage : undefined}
                              stageLive={role === 'assistant' && Boolean(stage)}
                              pending={role === 'assistant' && messageBusy}
                              avatar={{
                                ...assistantAvatarForTurn({
                                  stage,
                                  current:
                                    message.id === liveMessages.at(-1)?.id &&
                                    (message.id !== liveReply?.id ||
                                      replyReveal.active ||
                                      chatBusy),
                                  busy: messageBusy,
                                  stopping: stopState !== null,
                                  failed: Boolean(chat.error),
                                }),
                                followPointer:
                                  !messageBusy &&
                                  !chat.error &&
                                  (message.id !== liveReply?.id || replyReveal.active) &&
                                  message.id === liveMessages.at(-1)?.id,
                              }}
                            >
                              {text && !queryResult ? (
                                <AgentResponse
                                  format={role === 'assistant' ? 'markdown' : 'text'}
                                  interrupted={stage?.phase === 'interrupted'}
                                  ink={presenting ? replyInk : undefined}
                                  streaming={
                                    messageBusy &&
                                    role === 'assistant' &&
                                    stage?.phase !== 'completed' &&
                                    stage?.phase !== 'failed' &&
                                    stage?.phase !== 'interrupted'
                                  }
                                  className={role === 'user' ? 'text-inherit' : undefined}
                                >
                                  {displayedText}
                                </AgentResponse>
                              ) : null}
                              {queryResult ? <AgentQueryResult result={queryResult} /> : null}
                            </AgentMessage>
                          )
                        })}
                        {!streamIsSaved &&
                        (chatBusy || chat.error) &&
                        liveMessages.at(-1)?.role !== 'assistant' ? (
                          <AgentMessage
                            messageRole="assistant"
                            modelLabel={
                              selectedTurnModel
                                ? conversationModelLabel(selectedTurnModel.modelDisplayName)
                                : undefined
                            }
                            stage={{ phase: chat.error && !stopState ? 'failed' : 'understanding' }}
                            avatar={assistantAvatarForTurn({
                              current: true,
                              busy: chatBusy,
                              stopping: stopState !== null,
                              failed: Boolean(chat.error),
                            })}
                            stageLive
                          />
                        ) : null}
                        {chat.error ? (
                          <p role="alert" className="text-sm text-destructive">
                            {agentTransportErrorMessage(chat.error)}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </div>
                  {data.selectedConversation || data.canWrite ? (
                    <div
                      className={cn(
                        'shrink-0 px-4 pt-3 pb-4 md:px-8 md:pb-6 xl:px-10',
                        conversationTurns.length > 1 && '@3xl/chat:px-12',
                      )}
                    >
                      <div className="pr-(--agent-scrollbar-width)">
                        <div className="mx-auto w-full max-w-220">
                          {questionSet &&
                          (questionSet.schemaVersion !== 'scheme-clarification.v5' || !chatBusy) ? (
                            <div>
                              <AgentClarificationCard
                                key={questionSet.questionSetId}
                                questionSet={questionSet}
                                disabled={!data.canWrite}
                                pending={
                                  actionPending &&
                                  actionKey === `clarification:${questionSet.questionSetId}`
                                }
                                error={actionError}
                                agentBusy={chatBusy}
                                onSubmit={(answers) =>
                                  runAction(`clarification:${questionSet.questionSetId}`, () =>
                                    submitClarificationAnswersAction({
                                      conversationId: data.selectedConversation?.id ?? '',
                                      questionSetId: questionSet.questionSetId,
                                      idempotencyKey: randomUuid(),
                                      answers,
                                      modelVersionId,
                                    }),
                                  )
                                }
                              />
                            </div>
                          ) : null}
                          {!awaitingStructuredClarification ? (
                            <div className="grid gap-2">
                              {stopState === 'stopping' && (
                                <p role="status" className="text-sm text-muted-foreground">
                                  正在停止…
                                </p>
                              )}
                              {stopState === 'unconfirmed' && (
                                <div
                                  role="alert"
                                  className="flex items-center gap-2 text-sm text-destructive"
                                >
                                  停止状态尚未确认
                                  <Button variant="ghost" onClick={() => void stopReply()}>
                                    重试
                                  </Button>
                                </div>
                              )}
                              <AgentComposer
                                value={composer}
                                onChange={updateComposer}
                                onSend={sendMessage}
                                onQueue={queueMessage}
                                queued={queuedMessage}
                                onWithdrawQueued={withdrawQueuedMessage}
                                onCancel={() => void stopReply()}
                                stopping={stopState !== null}
                                busy={chatBusy}
                                disabled={!data.canWrite || actionPending || !modelVersionId}
                                suggestions={showQuickSuggestions ? quickSuggestions : undefined}
                                onSelectSuggestion={(prompt) => {
                                  updateComposer(prompt)
                                  composerRef.current?.focus()
                                }}
                                controls={
                                  <Select
                                    items={data.models.map((model) => ({
                                      value: model.modelVersionId,
                                      label: conversationModelLabel(model.modelDisplayName),
                                    }))}
                                    value={modelVersionId || null}
                                    onValueChange={(value) => setModelVersionId(value ?? '')}
                                    disabled={chatBusy || actionPending || !data.canWrite}
                                  >
                                    <SelectTrigger
                                      id="scheme-turn-model"
                                      size="sm"
                                      className="min-w-0 max-w-full border-transparent bg-transparent font-normal text-muted-foreground shadow-none hover:bg-accent-muted hover:text-accent-muted-foreground dark:bg-transparent dark:hover:bg-accent-muted dark:hover:text-accent-muted-foreground hover:[&_svg]:text-accent-muted-foreground"
                                      aria-label="选择本轮对话模型"
                                      title={
                                        selectedTurnModel
                                          ? `${selectedTurnModel.providerDisplayName} · ${selectedTurnModel.modelDisplayName}`
                                          : undefined
                                      }
                                    >
                                      <SelectValue
                                        className="min-w-0 truncate font-normal"
                                        placeholder="选择模型"
                                      />
                                    </SelectTrigger>
                                    <SelectContent
                                      align="start"
                                      className="w-max max-w-[calc(100vw-2rem)] sm:max-w-md"
                                    >
                                      <SelectGroup>
                                        {data.models.map((model) => (
                                          <SelectItem
                                            key={model.modelVersionId}
                                            value={model.modelVersionId}
                                            title={`${model.providerDisplayName} · ${model.modelDisplayName}`}
                                          >
                                            {model.providerDisplayName} · {model.modelDisplayName}
                                          </SelectItem>
                                        ))}
                                      </SelectGroup>
                                    </SelectContent>
                                  </Select>
                                }
                                textareaRef={composerRef}
                              />
                              {data.models.length === 0 ? (
                                <p role="alert" className="text-sm text-destructive">
                                  当前无法使用内容运营助手，请联系管理员检查模型服务。
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ) : null}
                </TabsContent>
                <TabsContent
                  value="trace"
                  motion="slide"
                  className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                >
                  <AgentTurnTracePanel
                    conversationId={conversationId}
                    turns={data.agentTurns}
                    focusTurnId={focusTurnId}
                    focusStepId={focusStepId}
                    canViewModelCalls={data.canViewModelCalls}
                    onShowReply={(userMessageId) => {
                      pauseConversationFollowing()
                      setActiveView('chat')
                      // The chat panel mounts on the next frame; then bring the Turn into view.
                      requestAnimationFrame(() =>
                        document
                          .getElementById(conversationTurnAnchorId(userMessageId))
                          ?.scrollIntoView({ block: 'start' }),
                      )
                    }}
                  />
                </TabsContent>
              </Tabs>
            </main>
            <ConversationArtifactPanel
              key={`${conversationId}:${selectedArtifactScheme?.id ?? 'empty'}`}
              scheme={selectedArtifactScheme}
              title={
                selectedArtifactScheme
                  ? schemeArtifactTitle(
                      selectedArtifactScheme,
                      objectiveSequences.get(selectedArtifactScheme.objectiveId),
                    )
                  : undefined
              }
              open={Boolean(conversationId) && artifactPanelOpen}
              onClose={closeArtifact}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
