import { publicAssetsOrigin } from '@/config/public-assets'
import { resolveBadgeAssets } from '@/modules/badge-assets/registry'
import {
  resolveBuddyAssetBundle,
  resolveBuddyAssetReference,
} from '@/modules/buddy-assets/registry'
import { clientApiContractRegistry } from '@/modules/client-api/contract-registry'
import {
  apiErrorSchema,
  clientApiVersion,
  clientContentSchemaVersion,
} from '@/modules/client-api/contracts/common'
import { learnerAvatarPresetPath } from '@/modules/learner-identity/profile'
import { rewardBadgeIds } from '@/modules/learning-rewards/badge-registry'
import { registeredAdvancedBuddyForms } from '@/modules/learning-rewards/buddy-progression'
import { basicBuddyFormName, buddyDefinitions } from '@/modules/learning-rewards/buddy-registry'
import { loadCurrentUserAgreement } from '@/modules/user-agreements/document'

type SuccessFixture = {
  name: string
  operationId: string
  kind: 'success'
  status: number
  body: Record<string, unknown>
}

type ErrorFixture = {
  name: string
  operationId: string
  kind: 'error'
  status: number
  body: Record<string, unknown>
}

export type ClientApiFixture = SuccessFixture | ErrorFixture

const ids = {
  account: '10000000-0000-4000-8000-000000000001',
  wordbook: '20000000-0000-4000-8000-000000000001',
  secondWordbook: '20000000-0000-4000-8000-000000000002',
  release: '30000000-0000-4000-8000-000000000001',
  secondRelease: '30000000-0000-4000-8000-000000000002',
  releaseItem: '40000000-0000-4000-8000-000000000001',
  word: '50000000-0000-4000-8000-000000000001',
  sense: '60000000-0000-4000-8000-000000000001',
  session: '70000000-0000-4000-8000-000000000001',
  redemption: '72000000-0000-4000-8000-000000000001',
  choiceQuestion: '80000000-0000-4000-8000-000000000001',
  trueFalseQuestion: '80000000-0000-4000-8000-000000000002',
  audioUk: 'a1000000-0000-4000-8000-000000000001',
  audioUs: 'a1000000-0000-4000-8000-000000000002',
  audioReading: 'a1000000-0000-4000-8000-000000000003',
  audioChoiceContext: 'a1000000-0000-4000-8000-000000000004',
  audioTrueFalseContext: 'a1000000-0000-4000-8000-000000000005',
  options: [
    '90000000-0000-4000-8000-000000000001',
    '90000000-0000-4000-8000-000000000002',
    '90000000-0000-4000-8000-000000000003',
    '90000000-0000-4000-8000-000000000004',
  ],
} as const

const requestId = 'req_fixture'
const timiAssetBundle = resolveBuddyAssetBundle('timi', 'base', 'https://api.example.com')
if (!timiAssetBundle) throw new TypeError('Timi buddy asset bundle is missing')
const eyewearAssetBundle = resolveBuddyAssetBundle(
  'dalmatian',
  'street-cool',
  'https://api.example.com',
)
if (!eyewearAssetBundle) throw new TypeError('Eyewear buddy asset bundle is missing')
const dalmatianFormLevels = { detective: 10, 'street-cool': 20, gentleman: 30 } as const
const timestamp = '2026-09-13T00:00:00.000Z'
const account = {
  accountId: ids.account,
  status: 'active',
  nickname: 'Luna·晨星',
  avatar: {
    type: 'preset',
    presetId: 'anonymous-avatar-01',
    url: new URL(learnerAvatarPresetPath('anonymous-avatar-01'), publicAssetsOrigin).toString(),
  },
}
const pronunciation = { uk: '/juːˈbɪkwɪtəs/', us: '/juːˈbɪkwətəs/' }
const senses = [
  {
    senseId: ids.sense,
    position: 1,
    partOfSpeech: 'adjective',
    definitionZh: '无处不在的',
  },
]
const options = [
  { optionId: ids.options[0], position: 1, text: { en: 'common everywhere', zh: '随处可见' } },
  { optionId: ids.options[1], position: 2, text: { en: 'rarely seen', zh: '很少见到' } },
  { optionId: ids.options[2], position: 3, text: { en: 'recently built', zh: '最近建成' } },
  { optionId: ids.options[3], position: 4, text: { en: 'carefully hidden', zh: '仔细隐藏' } },
]
const choiceQuestion = {
  questionId: ids.choiceQuestion,
  position: 1,
  questionType: 'single-choice.v1',
  context: {
    audioAssetId: ids.audioChoiceContext,
    segments: [
      { type: 'text', text: 'Digital tools are ' },
      { type: 'target', text: 'ubiquitous' },
      { type: 'text', text: ' in modern classrooms.' },
    ],
    translationZh: '数字工具在现代课堂中无处不在。',
  },
  prompt: { en: 'What does ubiquitous mean?', zh: 'ubiquitous 是什么意思？' },
  options,
  solution: {
    explanationZh: '语境表示工具在教室里普遍存在。',
    evidence: [{ quote: 'ubiquitous in modern classrooms', explanationZh: '说明它们到处都有。' }],
    answer: { optionId: ids.options[0] },
    optionAnalyses: options.map((option, index) => ({
      optionId: option.optionId,
      explanationZh: index === 0 ? '符合语境。' : '不符合语境。',
    })),
    distractorComparison: {
      distractorOptionId: ids.options[1],
      overviewZh: '核心区别在普遍与罕见。',
      correctPointZh: '表示普遍存在。',
      distractorPointZh: '表示很少出现。',
      conclusionZh: '选择普遍存在。',
    },
  },
}
const trueFalseQuestion = {
  questionId: ids.trueFalseQuestion,
  position: 2,
  questionType: 'true-false.v1',
  context: {
    audioAssetId: ids.audioTrueFalseContext,
    segments: [
      { type: 'target', text: 'Ubiquitous' },
      { type: 'text', text: ' access changed how students study.' },
    ],
    translationZh: '随处可用的访问方式改变了学生的学习。',
  },
  statement: { en: 'Access changed study habits.', zh: '这种访问方式改变了学习习惯。' },
  solution: {
    explanationZh: '原文直接说明了这一点。',
    evidence: [{ quote: 'changed how students study', explanationZh: '与陈述一致。' }],
    answer: { value: true },
  },
}
const wordbook = {
  wordbookId: ids.wordbook,
  code: 'contexta-core',
  purposeCode: 'purpose-f63e4eb21b5509133c38c93b',
  purposeName: '托福',
  themeName: '综合词汇',
  titleZh: '核心词汇',
  titleEn: 'Core Vocabulary',
  description: '面向学术与日常阅读的综合词汇练习，在多种原创场景中理解词义和用法。',
  // Titled cover for ('arch-book', '核心词汇', 'Core Vocabulary') at render version 2 (ADR 0101 §4).
  cover: {
    url: 'https://api.example.com/wordbook-covers/titled/20000000-0000-4000-8000-000000000001/cover-057580a1b17a1a60.webp',
    thumbnailUrl: 'https://api.example.com/wordbook-covers/arch-book-thumb.webp',
  },
  availability: 'available',
  releaseId: ids.release,
  totalWordCount: 100,
  accessTier: 'free',
  trialWordCount: null,
}
const paidWordbook = {
  ...wordbook,
  wordbookId: ids.secondWordbook,
  code: 'workplace-english',
  titleZh: '职场英语',
  titleEn: 'Workplace English',
  releaseId: ids.secondRelease,
  accessTier: 'paid',
  trialWordCount: 12,
}
const entitlement = {
  entitlementId: '20000000-0000-4000-8000-0000000000e1',
  scope: { type: 'allPaid' },
  startsAt: '2026-09-13T00:00:00.000Z',
  expiresAt: '2026-12-12T00:00:00.000Z',
  durationDays: 90,
  source: 'redemption',
}
const trainingSession = {
  clientSchemaVersion: clientContentSchemaVersion,
  sessionId: ids.session,
  version: 1,
  status: 'inProgress',
  purpose: 'practice',
  wordbookId: ids.wordbook,
  releaseId: ids.release,
  releaseItemId: ids.releaseItem,
  wordId: ids.word,
  questions: [
    {
      ...choiceQuestion,
      xpPreview: { base: 1, correctBonus: 5, claimedToday: false },
      state: 'pending',
      selectedAnswer: null,
      correct: null,
      handledAt: null,
      deferredAt: null,
      needsReview: false,
    },
    {
      ...trueFalseQuestion,
      xpPreview: { base: 1, correctBonus: 3, claimedToday: false },
      state: 'pending',
      selectedAnswer: null,
      correct: null,
      handledAt: null,
      deferredAt: null,
      needsReview: false,
    },
  ],
  questionCount: 2,
  handledQuestionCount: 0,
  needsReviewCount: 0,
  createdAt: timestamp,
  updatedAt: timestamp,
}

const rewardDaily = {
  date: '2026-09-13',
  timezone: 'Asia/Shanghai',
  goalQuestionCount: null,
  handledQuestionCount: 1,
  goalReached: false,
}
const rewardPracticeDays = {
  currentStreak: 1,
  longestStreak: 1,
  totalDays: 1,
  lastCompletedDate: '2026-09-13',
}

const releaseItem = {
  clientSchemaVersion: clientContentSchemaVersion,
  wordbookId: ids.wordbook,
  releaseId: ids.release,
  releaseItemId: ids.releaseItem,
  wordId: ids.word,
  position: 1,
  word: 'ubiquitous',
  pronunciation: {
    ...pronunciation,
    ukAudioAssetId: ids.audioUk,
    usAudioAssetId: ids.audioUs,
  },
  senses,
  learningPriority: 'high',
  relatedVocabulary: [
    { term: 'omnipresent', relation: 'synonym', noteZh: '同样表示无处不在，语气更正式。' },
    { term: 'rare', relation: 'antonym', noteZh: '表示罕见的，与无处不在相对。' },
    { term: 'ubiquity', relation: 'derivative', noteZh: '名词形式，表示普遍存在。' },
    { term: 'ubiquitous technology', relation: 'collocation', noteZh: '无处不在的技术。' },
  ],
  cardReading: {
    title: { en: 'Digital Tools', zh: '数字工具' },
    audioAssetId: ids.audioReading,
    paragraphs: [
      {
        segments: [
          { type: 'text', text: 'Digital tools are ' },
          { type: 'target', text: 'ubiquitous' },
          { type: 'text', text: '.' },
        ],
        translationZh: '数字工具无处不在。',
      },
    ],
  },
  questions: [choiceQuestion, trueFalseQuestion],
  requestId,
}

const candidates: ClientApiFixture[] = [
  ...(['without-audio', 'partial-audio'] as const).flatMap((variant): ClientApiFixture[] => {
    const noAudio = variant === 'without-audio'
    const questions = releaseItem.questions.map((question, index) => ({
      ...question,
      context: {
        ...question.context,
        audioAssetId: noAudio || index === 0 ? null : question.context.audioAssetId,
      },
    }))
    return [
      {
        name: `public-release-item-${variant}`,
        operationId: 'getReleaseItem',
        kind: 'success',
        status: 200,
        body: {
          ...releaseItem,
          pronunciation: {
            ...releaseItem.pronunciation,
            ukAudioAssetId: null,
            usAudioAssetId: noAudio ? null : ids.audioUs,
          },
          cardReading: { ...releaseItem.cardReading, audioAssetId: null },
          questions,
        },
      },
      {
        name: `training-session-${variant}`,
        operationId: 'getTrainingSession',
        kind: 'success',
        status: 200,
        body: {
          session: {
            ...trainingSession,
            questions: trainingSession.questions.map((question, index) => ({
              ...question,
              context: {
                ...question.context,
                audioAssetId: noAudio || index === 0 ? null : question.context.audioAssetId,
              },
            })),
          },
          requestId,
        },
      },
    ]
  }),

  ...[
    { name: 'training-xp-repeat', base: 1, correctBonus: 0, claimedToday: false },
    { name: 'training-xp-claimed-today', base: 0, correctBonus: 0, claimedToday: true },
    { name: 'training-xp-repeat-limit', base: 0, correctBonus: 0, claimedToday: false },
    { name: 'training-xp-partial-allowance', base: 1, correctBonus: 0, claimedToday: false },
  ].map(
    ({ name, ...xpPreview }): ClientApiFixture => ({
      name,
      operationId: 'getTrainingSession',
      kind: 'success',
      status: 200,
      body: {
        session: {
          ...trainingSession,
          questions: trainingSession.questions.map((question) => ({ ...question, xpPreview })),
        },
        requestId,
      },
    }),
  ),
  ...[
    {
      name: 'rewards-middle-level',
      xpTotal: 76,
      level: { level: 3, levelStartXp: 50, nextLevelXp: 90 },
    },
    {
      name: 'rewards-maximum-level',
      xpTotal: 20640,
      level: { level: 30, levelStartXp: 20640, nextLevelXp: null },
    },
  ].map(({ name, ...progress }) => ({
    name,
    operationId: 'getMyRewards',
    kind: 'success' as const,
    status: 200,
    body: {
      ...progress,
      pointsBalance: 0,
      daily: rewardDaily,
      practiceDays: rewardPracticeDays,
      badges: [],
      badgeAssets: resolveBadgeAssets('https://api.example.com'),
      learnedWordCount: 4,
      requestId,
    },
  })),
  ...[
    {
      name: 'training-event-level-up',
      xpTotal: 20,
      sessionXpGranted: 1,
      level: { level: 2, levelStartXp: 20, nextLevelXp: 50 },
      sessionLevelUp: { from: 1, to: 2 },
    },
    {
      name: 'training-event-without-level-up',
      xpTotal: 1,
      sessionXpGranted: 1,
      level: { level: 1, levelStartXp: 0, nextLevelXp: 20 },
      sessionLevelUp: null,
    },
  ].map(({ name, ...progress }) => ({
    name,
    operationId: 'appendTrainingEvent',
    kind: 'success' as const,
    status: 200,
    body: {
      acceptedEvent: 'reveal',
      completed: false,
      idempotent: false,
      requestId,
      session: {
        ...trainingSession,
        version: 2,
        handledQuestionCount: 1,
        needsReviewCount: 1,
        questions: trainingSession.questions.map((question, index) =>
          index === 0
            ? {
                ...question,
                state: 'revealed',
                handledAt: timestamp,
                needsReview: true,
                xpPreview: { base: 0, correctBonus: 0, claimedToday: true },
              }
            : question,
        ),
      },
      reward: {
        ...progress,
        eventXpGranted: 1,
        completionPointsGranted: 0,
        pointsBalance: 0,
        badgesGranted: [],
        goalReachedByEvent: false,
        daily: rewardDaily,
      },
    },
  })),
  {
    name: 'timi-base-asset-bundle',
    operationId: 'getBuddyAssetBundle',
    kind: 'success',
    status: 200,
    body: { bundle: timiAssetBundle, requestId },
  },
  {
    name: 'dalmatian-street-cool-eyewear-asset-bundle',
    operationId: 'getBuddyAssetBundle',
    kind: 'success',
    status: 200,
    body: { bundle: eyewearAssetBundle, requestId },
  },
  {
    name: 'buddy-asset-bundle-not-found',
    operationId: 'getBuddyAssetBundle',
    kind: 'error',
    status: 404,
    body: {
      code: 'BUDDY_ASSET_BUNDLE_NOT_FOUND',
      message: '伙伴素材包不存在',
      requestId,
    },
  },
  {
    name: 'rewards-before-goal-or-grants',
    operationId: 'getMyRewards',
    kind: 'success',
    status: 200,
    body: {
      xpTotal: 0,
      level: { level: 1, levelStartXp: 0, nextLevelXp: 20 },
      pointsBalance: 0,
      daily: {
        date: '2026-09-13',
        timezone: 'Asia/Shanghai',
        goalQuestionCount: null,
        handledQuestionCount: 0,
        goalReached: false,
      },
      practiceDays: { currentStreak: 0, longestStreak: 0, totalDays: 0, lastCompletedDate: null },
      badges: [],
      badgeAssets: resolveBadgeAssets('https://api.example.com'),
      learnedWordCount: 0,
      requestId,
    },
  },
  {
    name: 'daily-goal-with-existing-progress',
    operationId: 'setMyDailyGoal',
    kind: 'success',
    status: 200,
    body: {
      daily: {
        date: '2026-09-13',
        timezone: 'Asia/Shanghai',
        goalQuestionCount: 2,
        handledQuestionCount: 2,
        goalReached: true,
      },
      requestId,
    },
  },
  {
    name: 'empty-reward-ledger',
    operationId: 'listMyRewardTransactions',
    kind: 'success',
    status: 200,
    body: { items: [], nextCursor: null, requestId },
  },
  {
    name: 'buddy-catalog',
    operationId: 'listBuddies',
    kind: 'success',
    status: 200,
    body: {
      items: buddyDefinitions
        .filter((buddy) => resolveBuddyAssetReference(buddy.id, 'base', 'https://api.example.com'))
        .map((buddy) => ({
          id: buddy.id,
          name: buddy.name,
          kind: buddy.kind,
          acquisition: buddy.acquisition,
          pricePoints: buddy.acquisition === 'free' ? 0 : buddy.initialPricePoints,
          available: true,
          forms: [
            {
              ...resolveBuddyAssetReference(buddy.id, 'base', 'https://api.example.com'),
              name: basicBuddyFormName,
              requiredLevel: null,
            },
            ...registeredAdvancedBuddyForms
              .filter((form) => form.buddyId === buddy.id)
              .map((form) => ({
                ...resolveBuddyAssetReference(buddy.id, form.formId, 'https://api.example.com'),
                name: form.name,
                requiredLevel:
                  dalmatianFormLevels[form.formId as keyof typeof dalmatianFormLevels] ?? null,
              })),
          ],
        })),
      requestId,
    },
  },
  {
    name: 'unclaimed-buddies',
    operationId: 'getMyBuddies',
    kind: 'success',
    status: 200,
    body: { buddies: { currentBuddyId: null, owned: [] }, requestId },
  },
  {
    name: 'claimed-default-buddy',
    operationId: 'claimFreeBuddy',
    kind: 'success',
    status: 200,
    body: {
      buddies: {
        currentBuddyId: 'timi',
        owned: [{ buddyId: 'timi', acquiredAt: timestamp, selectedFormId: 'base' }],
      },
      requestId,
    },
  },
  {
    name: 'selected-historical-sunny-buddy',
    operationId: 'selectBuddy',
    kind: 'success',
    status: 200,
    body: {
      buddies: {
        currentBuddyId: 'robot',
        owned: [
          { buddyId: 'timi', acquiredAt: timestamp, selectedFormId: 'base' },
          { buddyId: 'robot', acquiredAt: timestamp, selectedFormId: 'base' },
        ],
      },
      requestId,
    },
  },
  ...(['getBuddyForms', 'selectBuddyForm'] as const).map((operationId) => ({
    name: `${operationId}-base-only`,
    operationId,
    kind: 'success' as const,
    status: 200,
    body: {
      buddyId: 'timi',
      accountLevel: 1,
      selectedFormId: 'base',
      forms: [
        {
          formId: 'base',
          name: basicBuddyFormName,
          requiredLevel: null,
          unlocked: true,
          unlockedAt: timestamp,
          available: false,
          bundleVersion: null,
          assetBundleUrl: null,
        },
      ],
      requestId,
    },
  })),
  {
    name: 'getBuddyForms-with-advanced-forms',
    operationId: 'getBuddyForms',
    kind: 'success',
    status: 200,
    body: {
      buddyId: 'dalmatian',
      accountLevel: 20,
      selectedFormId: 'street-cool',
      forms: [
        { formId: 'base', name: basicBuddyFormName, requiredLevel: null },
        ...registeredAdvancedBuddyForms
          .filter((form) => form.buddyId === 'dalmatian')
          .map((form) => ({
            formId: form.formId,
            name: form.name,
            requiredLevel: dalmatianFormLevels[form.formId as keyof typeof dalmatianFormLevels],
          })),
      ].map((form) => {
        const reference = resolveBuddyAssetReference(
          'dalmatian',
          form.formId,
          'https://api.example.com',
        )
        const unlocked = (form.requiredLevel ?? 0) <= 20
        return {
          ...form,
          unlocked,
          unlockedAt: unlocked ? timestamp : null,
          available: true,
          bundleVersion: reference?.bundleVersion ?? null,
          assetBundleUrl: reference?.assetBundleUrl ?? null,
        }
      }),
      requestId,
    },
  },
  {
    name: 'buddy-form-locked',
    operationId: 'selectBuddyForm',
    kind: 'error',
    status: 409,
    body: { code: 'BUDDY_FORM_LOCKED', message: '伙伴形态尚未解锁', requestId },
  },
  {
    name: 'buddy-form-unavailable',
    operationId: 'selectBuddyForm',
    kind: 'error',
    status: 404,
    body: { code: 'BUDDY_FORM_NOT_AVAILABLE', message: '伙伴形态当前不可用', requestId },
  },
  {
    name: 'redeemed-paid-buddy',
    operationId: 'redeemBuddy',
    kind: 'success',
    status: 200,
    body: {
      redemption: {
        redemptionId: ids.redemption,
        buddyId: 'strawberry',
        pointsSpent: 20,
        redeemedAt: timestamp,
      },
      buddies: {
        currentBuddyId: 'timi',
        owned: [
          { buddyId: 'timi', acquiredAt: timestamp, selectedFormId: 'base' },
          { buddyId: 'strawberry', acquiredAt: timestamp, selectedFormId: 'base' },
        ],
      },
      pointsBalance: 4,
      badgesGranted: ['firstBuddyRedemption'],
      requestId,
    },
  },
  {
    name: 'buddy-already-owned',
    operationId: 'redeemBuddy',
    kind: 'error',
    status: 409,
    body: { code: 'BUDDY_ALREADY_OWNED', message: '已经拥有该伙伴', requestId },
  },
  {
    name: 'buddy-insufficient-points',
    operationId: 'redeemBuddy',
    kind: 'error',
    status: 409,
    body: { code: 'INSUFFICIENT_POINTS', message: '积分不足', requestId },
  },
  {
    name: 'buddy-not-available',
    operationId: 'redeemBuddy',
    kind: 'error',
    status: 404,
    body: { code: 'BUDDY_NOT_AVAILABLE', message: '伙伴当前不可获得', requestId },
  },
  {
    name: 'public-wordbook-catalog',
    operationId: 'listPublicWordbooks',
    kind: 'success',
    status: 200,
    body: { items: [wordbook, paidWordbook], requestId },
  },
  {
    name: 'my-entitlements',
    operationId: 'listMyEntitlements',
    kind: 'success',
    status: 200,
    body: {
      items: [
        entitlement,
        {
          entitlementId: '20000000-0000-4000-8000-0000000000e2',
          scope: { type: 'wordbook', wordbookId: ids.secondWordbook, wordbookTitleZh: '职场英语' },
          startsAt: '2026-09-01T00:00:00.000Z',
          expiresAt: null,
          durationDays: null,
          source: 'grant',
        },
      ],
      requestId,
    },
  },
  {
    name: 'redeem-code-season-pass',
    operationId: 'redeemEntitlementCode',
    kind: 'success',
    status: 200,
    body: { entitlement, badgesGranted: [], requestId },
  },
  {
    name: 'redeem-code-yearly-membership-medal',
    operationId: 'redeemEntitlementCode',
    kind: 'success',
    status: 200,
    body: {
      entitlement: { ...entitlement, expiresAt: '2027-09-13T00:00:00.000Z', durationDays: 365 },
      badgesGranted: ['yearlyMembershipActivated'],
      requestId,
    },
  },
  {
    name: 'redeem-code-yearly-membership-replay',
    operationId: 'redeemEntitlementCode',
    kind: 'success',
    status: 200,
    body: {
      entitlement: { ...entitlement, expiresAt: '2027-09-13T00:00:00.000Z', durationDays: 365 },
      badgesGranted: [],
      requestId,
    },
  },
  {
    name: 'redeem-code-invalid',
    operationId: 'redeemEntitlementCode',
    kind: 'error',
    status: 404,
    body: { code: 'REDEMPTION_CODE_INVALID', message: '兑换码无效', requestId },
  },
  {
    name: 'redeem-code-expired',
    operationId: 'redeemEntitlementCode',
    kind: 'error',
    status: 410,
    body: { code: 'REDEMPTION_CODE_EXPIRED', message: '兑换码已过期', requestId },
  },
  {
    name: 'redeem-code-already-owned',
    operationId: 'redeemEntitlementCode',
    kind: 'error',
    status: 409,
    body: { code: 'ENTITLEMENT_ALREADY_OWNED', message: '已经拥有该词本权益', requestId },
  },
  {
    name: 'redeem-code-rate-limited',
    operationId: 'redeemEntitlementCode',
    kind: 'error',
    status: 429,
    body: { code: 'RATE_LIMITED', message: '尝试次数过多，请稍后再试', requestId },
  },
  {
    name: 'training-session-wordbook-access-required',
    operationId: 'createOrResumeTrainingSession',
    kind: 'error',
    status: 403,
    body: {
      code: 'WORDBOOK_ACCESS_REQUIRED',
      message: '需要词本权益才能学习这个词',
      requestId,
      details: { wordbookId: ids.secondWordbook },
    },
  },
  {
    name: 'public-release-item-with-both-question-types',
    operationId: 'getReleaseItem',
    kind: 'success',
    status: 200,
    body: releaseItem,
  },
  {
    name: 'authenticated-audio-playback',
    operationId: 'issueAudioAssetPlayback',
    kind: 'success',
    status: 200,
    body: {
      audioAssetId: ids.audioReading,
      playbackUrl:
        'https://objects.example.com/private-media/opaque-object?X-Amz-Signature=redacted',
      expiresAt: '2026-09-13T00:05:00.000Z',
      requestId,
    },
  },
  {
    name: 'wechat-seven-day-bearer-login',
    operationId: 'loginWithWechat',
    kind: 'success',
    status: 200,
    body: {
      purpose: 'login',
      account,
      accessToken: 'opaque-wechat-access-token',
      accessTokenExpiresAt: '2026-09-20T00:00:00.000Z',
      sessionId: ids.session,
      requestId,
    },
  },
  {
    name: 'wechat-account-closure-reauthentication',
    operationId: 'loginWithWechat',
    kind: 'success',
    status: 200,
    body: {
      purpose: 'accountClosure',
      account,
      closureReauthToken: 'opaque-closure-reauth-token',
      expiresAt: '2026-09-13T00:10:00.000Z',
      requestId,
    },
  },
  {
    name: 'qq-oauth-transaction',
    operationId: 'createQqOAuthTransaction',
    kind: 'success',
    status: 201,
    body: {
      authorizationUrl: 'https://graph.qq.com/oauth2.0/authorize?state=opaque-state',
      expiresAt: '2026-09-13T00:10:00.000Z',
      requestId,
    },
  },
  {
    name: 'qq-handoff-login',
    operationId: 'exchangeQqHandoff',
    kind: 'success',
    status: 200,
    body: {
      purpose: 'login',
      account,
      accessToken: 'opaque-qq-access-token',
      accessTokenExpiresAt: '2026-09-13T00:15:00.000Z',
      sessionId: ids.session,
      requestId,
    },
  },
  {
    name: 'qq-account-closure-reauthentication',
    operationId: 'exchangeQqHandoff',
    kind: 'success',
    status: 200,
    body: {
      purpose: 'accountClosure',
      account,
      closureReauthToken: 'opaque-closure-reauth-token',
      expiresAt: '2026-09-13T00:10:00.000Z',
      requestId,
    },
  },
  {
    name: 'closure-request-created',
    operationId: 'createMyClosureRequest',
    kind: 'success',
    status: 201,
    body: {
      closureRequestId: 'a0000000-0000-4000-8000-000000000001',
      status: 'pending',
      scheduledCloseAt: '2026-09-20T00:00:00.000Z',
      requestId,
    },
  },
  {
    name: 'closure-pending-action-only',
    operationId: 'loginWithWechat',
    kind: 'success',
    status: 200,
    body: {
      purpose: 'closureAction',
      account: { ...account, status: 'closurePending' },
      closureRequestId: 'a0000000-0000-4000-8000-000000000001',
      scheduledCloseAt: '2026-09-20T00:00:00.000Z',
      closureActionToken: 'opaque-closure-action-token',
      expiresAt: '2026-09-13T00:10:00.000Z',
      requestId,
    },
  },
  {
    name: 'closure-cancelled-without-session',
    operationId: 'cancelMyClosureRequest',
    kind: 'success',
    status: 200,
    body: {
      closureRequestId: 'a0000000-0000-4000-8000-000000000001',
      status: 'cancelled',
      accountStatus: 'active',
      requestId,
    },
  },
  {
    name: 'authenticated-training-session',
    operationId: 'getTrainingSession',
    kind: 'success',
    status: 200,
    body: { session: trainingSession, requestId },
  },
  {
    name: 'revoked-learning-state-safe-vocabulary',
    operationId: 'getMyLearningState',
    kind: 'success',
    status: 200,
    body: {
      currentWordbook: {
        wordbookId: ids.wordbook,
        name: '核心词汇',
        availability: 'revoked',
        hasLearningHistory: true,
      },
      resumableSessions: [],
      wordbooks: [
        {
          wordbookId: ids.wordbook,
          name: '核心词汇',
          availability: 'revoked',
          progress: {
            totalWordCount: 100,
            completedWordCount: 1,
            inProgressWordCount: 0,
            needsReviewCount: 0,
            lastLearnedAt: timestamp,
          },
          words: [
            {
              wordId: ids.word,
              releaseItemId: ids.releaseItem,
              position: 1,
              word: 'ubiquitous',
              pronunciation,
              senses,
            },
          ],
        },
      ],
      lastLearnedAt: timestamp,
      requestId,
    },
  },
  {
    name: 'bookmark-with-current-context',
    operationId: 'setMyBookmark',
    kind: 'success',
    status: 200,
    body: {
      bookmark: {
        wordId: ids.word,
        word: 'ubiquitous',
        pronunciation,
        senses,
        contextWordbookId: ids.wordbook,
        contextAvailable: true,
        availableContexts: [
          {
            wordbookId: ids.wordbook,
            wordbookName: '核心词汇',
            releaseId: ids.release,
            releaseItemId: ids.releaseItem,
          },
        ],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      requestId,
    },
  },
  {
    name: 'today-without-practice',
    operationId: 'getMyToday',
    kind: 'success',
    status: 200,
    body: {
      date: '2026-09-13',
      timezone: 'Asia/Shanghai',
      handledQuestionCount: 0,
      xpGranted: 0,
      pointsGranted: 0,
      wordbooks: [],
      requestId,
    },
  },
  {
    // The second Wordbook only re-handled questions already counted in the first one that day,
    // so it earns no question count or XP but still records its first word completion.
    name: 'today-across-two-wordbooks',
    operationId: 'getMyToday',
    kind: 'success',
    status: 200,
    body: {
      date: '2026-09-13',
      timezone: 'Asia/Shanghai',
      handledQuestionCount: 12,
      xpGranted: 46,
      pointsGranted: 3,
      wordbooks: [
        {
          wordbookId: ids.secondWordbook,
          name: '学术阅读词汇',
          handledQuestionCount: 0,
          completedWordCount: 1,
          xpGranted: 0,
          pointsGranted: 1,
          lastActivityAt: '2026-09-13T03:10:00.000Z',
        },
        {
          wordbookId: ids.wordbook,
          name: '核心词汇',
          handledQuestionCount: 12,
          completedWordCount: 1,
          xpGranted: 46,
          pointsGranted: 2,
          lastActivityAt: '2026-09-13T02:42:00.000Z',
        },
      ],
      requestId,
    },
  },
  {
    name: 'learner-wordbooks-with-and-without-history',
    operationId: 'listMyWordbooks',
    kind: 'success',
    status: 200,
    body: {
      activeWordbookId: ids.wordbook,
      completedWordbookCount: 1,
      items: [
        {
          ...wordbook,
          totalWordCount: 3,
          learning: {
            hasLearningHistory: true,
            completedWordCount: 3,
            lastLearnedAt: '2026-09-13T02:42:00.000Z',
            firstLearnedAt: '2026-09-01T11:05:00.000Z',
            totalHandledQuestionCount: 58,
          },
          access: { learnable: 'all', expiresAt: null },
        },
        {
          ...wordbook,
          wordbookId: ids.secondWordbook,
          code: 'academic-reading',
          titleZh: '学术阅读词汇',
          titleEn: 'Academic Reading Vocabulary',
          description: null,
          releaseId: ids.secondRelease,
          accessTier: 'paid',
          trialWordCount: 12,
          learning: {
            hasLearningHistory: false,
            completedWordCount: 0,
            lastLearnedAt: null,
            firstLearnedAt: null,
            totalHandledQuestionCount: 0,
          },
          access: { learnable: 'trial', expiresAt: null },
        },
      ],
      requestId,
    },
  },
  {
    name: 'account-wide-seven-day-statistics',
    operationId: 'getMyStatistics',
    kind: 'success',
    status: 200,
    body: {
      window: '7d',
      timezone: 'Asia/Shanghai',
      totalNewWordCount: 3,
      totalHandledQuestionCount: 29,
      goalReachedDayCount: 3,
      days: [
        { date: '2026-09-07', newWordCount: 0, handledQuestionCount: 0, goalReached: null },
        { date: '2026-09-08', newWordCount: 1, handledQuestionCount: 10, goalReached: true },
        { date: '2026-09-09', newWordCount: 0, handledQuestionCount: 4, goalReached: false },
        { date: '2026-09-10', newWordCount: 0, handledQuestionCount: 0, goalReached: null },
        { date: '2026-09-11', newWordCount: 1, handledQuestionCount: 10, goalReached: true },
        { date: '2026-09-12', newWordCount: 0, handledQuestionCount: 0, goalReached: false },
        { date: '2026-09-13', newWordCount: 1, handledQuestionCount: 5, goalReached: true },
      ],
      requestId,
    },
  },
  {
    name: 'seven-day-statistics-after-lowering-todays-goal',
    operationId: 'getMyStatistics',
    kind: 'success',
    status: 200,
    body: {
      window: '7d',
      timezone: 'Asia/Shanghai',
      totalNewWordCount: 0,
      totalHandledQuestionCount: 5,
      goalReachedDayCount: 1,
      days: [
        { date: '2026-09-07', newWordCount: 0, handledQuestionCount: 0, goalReached: null },
        { date: '2026-09-08', newWordCount: 0, handledQuestionCount: 0, goalReached: null },
        { date: '2026-09-09', newWordCount: 0, handledQuestionCount: 0, goalReached: null },
        { date: '2026-09-10', newWordCount: 0, handledQuestionCount: 0, goalReached: null },
        { date: '2026-09-11', newWordCount: 0, handledQuestionCount: 0, goalReached: null },
        { date: '2026-09-12', newWordCount: 0, handledQuestionCount: 0, goalReached: null },
        { date: '2026-09-13', newWordCount: 0, handledQuestionCount: 5, goalReached: true },
      ],
      requestId,
    },
  },
  {
    name: 'session-version-conflict',
    operationId: 'appendTrainingEvent',
    kind: 'error',
    status: 409,
    body: {
      code: 'SESSION_VERSION_CONFLICT',
      message: '训练进度已在其他设备更新',
      requestId,
      details: { currentVersion: 2 },
    },
  },
  {
    name: 'buddy-not-available',
    operationId: 'claimFreeBuddy',
    kind: 'error',
    status: 404,
    body: { code: 'BUDDY_NOT_AVAILABLE', message: '伙伴不可领取', requestId },
  },
  {
    name: 'revoked-release',
    operationId: 'getReleaseItem',
    kind: 'error',
    status: 410,
    body: { code: 'RELEASE_REVOKED', message: '当前发布已吊销', requestId },
  },
  {
    name: 'suspended-account',
    operationId: 'getMyProfile',
    kind: 'error',
    status: 403,
    body: { code: 'ACCOUNT_SUSPENDED', message: '账户已停用', requestId },
  },
  {
    name: 'authentication-required',
    operationId: 'getMyProfile',
    kind: 'error',
    status: 401,
    body: { code: 'AUTHENTICATION_REQUIRED', message: '请先登录', requestId },
  },
  {
    name: 'release-item-not-found',
    operationId: 'getReleaseItem',
    kind: 'error',
    status: 404,
    body: { code: 'RELEASE_ITEM_NOT_FOUND', message: '发布词条不存在', requestId },
  },
  {
    name: 'invalid-training-request',
    operationId: 'createOrResumeTrainingSession',
    kind: 'error',
    status: 422,
    body: { code: 'INVALID_REQUEST', message: '请求内容无效', requestId },
  },
]

const medalOverview = candidates.find(
  (fixture) => fixture.operationId === 'getMyRewards' && fixture.kind === 'success',
)
if (!medalOverview) throw new Error('Medal overview fixture is missing')
candidates.push({
  ...medalOverview,
  name: 'account-medals-eight-silver-four-gold',
  body: {
    ...medalOverview.body,
    badges: rewardBadgeIds.map((badgeId) => ({ badgeId, grantedAt: timestamp })),
  },
})

const fixtureGoalPlan = {
  mode: 'threePart',
  onboarding: 'completed',
  targets: { minutes: 15, questions: 12, words: 3 },
  enabled: true,
  legacyQuestionCount: 12,
  date: '2026-10-17',
  timezone: 'Asia/Shanghai',
  progress: { questions: 12, seconds: 900, words: 3 },
  satisfied: true,
  achievement: { at: '2026-10-17T04:00:00.000Z', reason: 'practice' },
}
for (const reason of ['practice', 'adjustment', 'reenabled'])
  candidates.push({
    name: `goal-plan-achieved-${reason}`,
    operationId: 'reportMyPracticeHeartbeat',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      clock: {
        clockId: ids.session,
        sequence: 1,
        status: 'active',
        serverTime: timestamp,
        heartbeatIntervalSeconds: 15,
        timeoutSeconds: 45,
      },
      goalPlan: { ...fixtureGoalPlan, achievement: { ...fixtureGoalPlan.achievement, reason } },
      replayed: false,
      achievedByRequest: reason === 'practice',
    },
  })
for (const onboarding of ['required', 'exempt'])
  candidates.push({
    name: `goal-plan-${onboarding}`,
    operationId: 'getMyGoalPlan',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      goalPlan: {
        ...fixtureGoalPlan,
        mode: 'legacy',
        onboarding,
        targets: null,
        enabled: false,
        legacyQuestionCount: null,
        progress: { questions: 0, seconds: 0, words: 0 },
        satisfied: false,
        achievement: null,
      },
      history: Array.from({ length: 7 }, (_, i) => ({
        date: `2026-10-${11 + i}`,
        mode: 'legacy',
        targets: null,
        enabled: false,
        progress: { questions: 0, seconds: 0, words: 0 },
        achievement: null,
      })),
    },
  })
for (const enabled of [true, false])
  candidates.push({
    name: `goal-plan-${enabled ? 'partial' : 'disabled'}`,
    operationId: 'updateMyGoalPlan',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      goalPlan: {
        ...fixtureGoalPlan,
        enabled,
        progress: { questions: 1, seconds: 30, words: 0 },
        satisfied: false,
        achievement: null,
      },
      replayed: false,
      achievedByRequest: false,
    },
  })
candidates.push({
  name: 'goal-plan-answers-saved',
  operationId: 'submitMyGoalAnswers',
  kind: 'success',
  status: 200,
  body: {
    requestId,
    goalPlan: {
      ...fixtureGoalPlan,
      progress: { questions: 0, seconds: 0, words: 0 },
      satisfied: false,
      achievement: null,
    },
    replayed: false,
    achievedByRequest: false,
  },
})

const questionReport = {
  reportId: 'b2000000-0000-4000-8000-000000000001',
  category: 'answer_wrong',
  createdAt: timestamp,
}
candidates.push(
  {
    name: 'question-report-created',
    operationId: 'reportQuestionProblem',
    kind: 'success',
    status: 201,
    body: { requestId, report: questionReport },
  },
  {
    name: 'question-report-already-open',
    operationId: 'reportQuestionProblem',
    kind: 'success',
    status: 200,
    body: { requestId, report: questionReport },
  },
  {
    name: 'question-report-question-not-found',
    operationId: 'reportQuestionProblem',
    kind: 'error',
    status: 404,
    body: { code: 'QUESTION_NOT_FOUND', message: '题目不属于当前会话', requestId },
  },
  {
    name: 'question-report-limit-reached',
    operationId: 'reportQuestionProblem',
    kind: 'error',
    status: 429,
    body: { code: 'REPORT_LIMIT_REACHED', message: '今天反馈次数已达上限，明天再试', requestId },
  },
)

// API 11.4.0 (ADR 0097): live likes of a card reading.
candidates.push(
  {
    name: 'card-reading-like-not-liked',
    operationId: 'getCardReadingLike',
    kind: 'success',
    status: 200,
    body: { requestId, like: { count: 1286, likedByMe: false } },
  },
  {
    name: 'card-reading-like-none',
    operationId: 'getCardReadingLike',
    kind: 'success',
    status: 200,
    body: { requestId, like: { count: 0, likedByMe: false } },
  },
  {
    name: 'card-reading-like-revoked',
    operationId: 'getCardReadingLike',
    kind: 'error',
    status: 410,
    body: { code: 'RELEASE_REVOKED', message: '当前发布已吊销', requestId },
  },
  {
    name: 'card-reading-like-liked',
    operationId: 'likeCardReading',
    kind: 'success',
    status: 200,
    body: { requestId, like: { count: 1287, likedByMe: true } },
  },
  {
    name: 'card-reading-like-not-found',
    operationId: 'likeCardReading',
    kind: 'error',
    status: 404,
    body: { code: 'RELEASE_ITEM_NOT_FOUND', message: '发布词条不存在', requestId },
  },
  {
    name: 'card-reading-like-release-changed',
    operationId: 'likeCardReading',
    kind: 'error',
    status: 409,
    body: {
      code: 'RELEASE_CHANGED',
      message: '当前发布已变化，请刷新后重试',
      requestId,
      details: { currentReleaseId: ids.release },
    },
  },
  {
    name: 'card-reading-like-unliked',
    operationId: 'unlikeCardReading',
    kind: 'success',
    status: 200,
    body: { requestId, like: { count: 1286, likedByMe: false } },
  },
)

const userAgreement = loadCurrentUserAgreement()
const pendingUserAgreement = {
  currentVersion: userAgreement.version,
  acceptedVersion: null,
  acceptanceRequired: true,
}

candidates.push(
  {
    name: 'user-agreement',
    operationId: 'getUserAgreement',
    kind: 'success',
    status: 200,
    body: { requestId, agreement: userAgreement },
  },
  {
    name: 'my-profile-user-agreement-pending',
    operationId: 'getMyProfile',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      account: { ...account, loginProviders: ['wechat'], maskedPhone: null },
      userAgreement: pendingUserAgreement,
    },
  },
  {
    name: 'my-profile-user-agreement-updated',
    operationId: 'getMyProfile',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      account: { ...account, loginProviders: ['wechat'], maskedPhone: '+86 138****8000' },
      userAgreement: { ...pendingUserAgreement, acceptedVersion: '2026-01-01' },
    },
  },
  {
    name: 'user-agreement-accepted',
    operationId: 'acceptUserAgreement',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      userAgreement: {
        ...pendingUserAgreement,
        acceptedVersion: userAgreement.version,
        acceptanceRequired: false,
      },
    },
  },
  {
    name: 'user-agreement-version-outdated',
    operationId: 'acceptUserAgreement',
    kind: 'error',
    status: 409,
    body: {
      code: 'USER_AGREEMENT_VERSION_OUTDATED',
      message: '用户服务协议已更新，请阅读后重新确认',
      requestId,
      details: { currentVersion: userAgreement.version },
    },
  },
)

function validatedFixture(fixture: ClientApiFixture): ClientApiFixture {
  const endpoint = clientApiContractRegistry.find(
    (candidate) => candidate.operationId === fixture.operationId,
  )
  if (!endpoint) throw new TypeError(`Unknown fixture operation: ${fixture.operationId}`)
  if (fixture.kind === 'success') {
    if (
      endpoint.success.kind !== 'json' ||
      (endpoint.success.status !== fixture.status &&
        endpoint.success.existing?.status !== fixture.status)
    ) {
      throw new TypeError(`Fixture success status does not match ${fixture.operationId}`)
    }
    return {
      ...fixture,
      body: endpoint.success.schema.parse(fixture.body) as Record<string, unknown>,
    }
  }
  const definition = endpoint.errors.find((error) => error.code === fixture.body.code)
  if (!definition || definition.status !== fixture.status) {
    throw new TypeError(`Fixture error does not match ${fixture.operationId}`)
  }
  return { ...fixture, body: apiErrorSchema.parse(fixture.body) }
}

// These are protocol fixtures, not real signatures or evidence of a Provider purchase.
candidates.push(
  {
    name: 'store-memberships-and-wordbook',
    operationId: 'listStoreProducts',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      items: [
        {
          productId: 'membership_quarter',
          kind: 'quarterly',
          priceFen: 6900,
          durationDays: 90,
          purchasable: true,
          reason: null,
        },
        {
          productId: 'membership_year',
          kind: 'yearly',
          priceFen: 19900,
          durationDays: 365,
          purchasable: true,
          reason: null,
        },
        {
          productId: 'f0ee946c6a37dad02bd1',
          kind: 'wordbook',
          priceFen: 1990,
          durationDays: null,
          purchasable: true,
          reason: null,
        },
      ],
    },
  },
  {
    name: 'store-membership-confirmation-pending',
    operationId: 'listStoreProducts',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      items: ['quarterly', 'yearly'].map((kind) => ({
        productId: kind === 'quarterly' ? 'membership_quarter' : 'membership_year',
        kind,
        priceFen: kind === 'quarterly' ? 6900 : 19900,
        durationDays: kind === 'quarterly' ? 90 : 365,
        purchasable: false,
        reason: 'pending_order',
      })),
    },
  },
  {
    name: 'sandbox-store-order-parameters',
    operationId: 'createStoreOrder',
    kind: 'success',
    status: 201,
    body: {
      requestId,
      orderId: '20000000-0000-4000-8000-0000000000f1',
      mode: 'short_series_goods',
      signData:
        '{"offerId":"fixture-offer","buyQuantity":1,"env":1,"currencyType":"CNY","productId":"membership_quarter","goodsPrice":6900,"outTradeNo":"VP000000000000000000000000000001","attach":"20000000-0000-4000-8000-0000000000f1"}',
      paySig: 'a'.repeat(64),
      signature: 'b'.repeat(64),
    },
  },
  {
    name: 'store-order-created',
    operationId: 'getStoreOrder',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      orderId: '20000000-0000-4000-8000-0000000000f1',
      status: 'created',
      entitlement: null,
      badgesGranted: [],
    },
  },
  {
    name: 'store-order-granted',
    operationId: 'getStoreOrder',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      orderId: '20000000-0000-4000-8000-0000000000f1',
      status: 'granted',
      entitlement: { ...entitlement, source: 'purchase' },
      badgesGranted: [],
    },
  },
  {
    name: 'store-order-yearly-membership-medal',
    operationId: 'getStoreOrder',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      orderId: '20000000-0000-4000-8000-0000000000f2',
      status: 'granted',
      entitlement: {
        ...entitlement,
        source: 'purchase',
        expiresAt: '2027-09-13T00:00:00.000Z',
        durationDays: 365,
      },
      badgesGranted: ['yearlyMembershipActivated'],
    },
  },
  {
    name: 'store-order-full-refund',
    operationId: 'getStoreOrder',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      orderId: '20000000-0000-4000-8000-0000000000f1',
      status: 'closed',
      entitlement: null,
      badgesGranted: [],
    },
  },
  {
    name: 'store-pending-order-conflict',
    operationId: 'createStoreOrder',
    kind: 'error',
    status: 409,
    body: { requestId, code: 'PENDING_ORDER', message: '支付正在确认，请稍后查看' },
  },
)

// API 12.5.0 (ADR 0103 §2): single-question challenges.
const shareToken = 'q8Zt3vN0bW1yR4cK7mXp2A'
const shareImageUrl =
  'https://objects.example.com/private-media/opaque-object?X-Amz-Signature=redacted'
const { solution: _choiceSolution, ...choiceChallengeQuestion } = choiceQuestion
candidates.push(
  {
    name: 'share-challenge-issued',
    operationId: 'issueShareChallenge',
    kind: 'success',
    status: 201,
    body: {
      requestId,
      challenge: { token: shareToken, createdAt: timestamp, shareImageUrl },
    },
  },
  {
    name: 'share-challenge-existing',
    operationId: 'issueShareChallenge',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      challenge: { token: shareToken, createdAt: timestamp, shareImageUrl: null },
    },
  },
  {
    name: 'share-challenge-available',
    operationId: 'getShareChallenge',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      challenge: {
        status: 'available',
        wordbookId: ids.wordbook,
        releaseId: ids.release,
        releaseItemId: ids.releaseItem,
        wordId: ids.word,
        word: releaseItem.word,
        pronunciation: releaseItem.pronunciation,
        sharedByMe: false,
        question: choiceChallengeQuestion,
      },
    },
  },
  {
    name: 'share-challenge-release-changed',
    operationId: 'getShareChallenge',
    kind: 'success',
    status: 200,
    body: { requestId, challenge: { status: 'unavailable', wordbookId: ids.wordbook } },
  },
  {
    name: 'share-challenge-not-found',
    operationId: 'getShareChallenge',
    kind: 'error',
    status: 404,
    body: { code: 'SHARE_CHALLENGE_NOT_FOUND', message: '挑战不存在', requestId },
  },
  {
    name: 'share-challenge-answered-correct',
    operationId: 'answerShareChallenge',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      result: {
        correct: true,
        questionAccuracy: 38,
        wordbookId: ids.wordbook,
        question: choiceQuestion,
      },
    },
  },
  {
    name: 'share-challenge-answered-below-accuracy-threshold',
    operationId: 'answerShareChallenge',
    kind: 'success',
    status: 200,
    body: {
      requestId,
      result: {
        correct: false,
        questionAccuracy: null,
        wordbookId: ids.wordbook,
        question: choiceQuestion,
      },
    },
  },
  {
    name: 'share-challenge-answer-unavailable',
    operationId: 'answerShareChallenge',
    kind: 'error',
    status: 409,
    body: {
      code: 'SHARE_CHALLENGE_UNAVAILABLE',
      message: '这道题已更新，去词本看看吧',
      requestId,
      details: { wordbookId: ids.wordbook },
    },
  },
  {
    name: 'share-challenge-own-answer',
    operationId: 'answerShareChallenge',
    kind: 'error',
    status: 409,
    body: { code: 'OWN_SHARE_CHALLENGE', message: '自己分享的题请在练习中作答', requestId },
  },
)

export function generateClientApiFixtureDocument() {
  return {
    schemaVersion: 'client-api-fixtures.v1',
    clientApiVersion,
    fixtures: candidates.map(validatedFixture),
  }
}

export function serializeClientApiFixtureDocument(
  document = generateClientApiFixtureDocument(),
): string {
  return `${JSON.stringify(document, null, 2)}\n`
}
