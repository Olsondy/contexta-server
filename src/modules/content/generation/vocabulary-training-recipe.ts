import {
  WORDBOOK_NAME_MAX_LENGTH,
  WORDBOOK_TITLE_EN_MAX_LENGTH,
} from '@/modules/content/wordbook-cover-presets'
import { WORDBOOK_DESCRIPTION_MAX_LENGTH } from '@/modules/content/wordbook-description'
import type { ClarificationStrategyVersionBody } from './agent-configuration-contracts'
import type { GenerationRecipeDefinition } from './content-operations-definition'
import {
  CONTENT_GENERATE_INTENT_KEY,
  VOCABULARY_TRAINING_RECIPE_KEY,
} from './content-operations-keys'
import { vocabularyTrainingRecipeConfigurationSchema } from './tts-capabilities'

const defaultClarificationStrategy: ClarificationStrategyVersionBody = {
  schemaVersion: 'agent-clarification-strategy.v1',
  intentKey: CONTENT_GENERATE_INTENT_KEY,
  recipeKey: VOCABULARY_TRAINING_RECIPE_KEY,
  purposeListFactId: 'learningPurposes',
  interaction: {
    minSuggestions: 2,
    maxSuggestions: 4,
    questionGroups: [
      {
        groupId: 'purposeRequirements',
        factIds: [
          'purposeGuidance',
          'learningGoal',
          'difficulty',
          'learningScenes',
          'wordbookName',
          'wordbookTitleEn',
        ],
      },
      {
        groupId: 'trainingFormat',
        factIds: ['questionsPerWord', 'readingLength', 'analysisDepth'],
      },
    ],
  },
  // Declared in the order the assistant asks: each purpose's own requirements before its
  // one-of target, then the shared training format.
  requirementGroups: [
    {
      groupId: 'purposes',
      scope: 'scheme',
      operator: 'all_of',
      factIds: ['learningPurposes'],
    },
    {
      groupId: 'purposeRequirements',
      scope: 'purpose',
      operator: 'all_of',
      factIds: ['purposeGuidance', 'learningGoal', 'difficulty', 'learningScenes'],
    },
    {
      groupId: 'wordbookDestination',
      scope: 'purpose',
      operator: 'one_of',
      defaultAlternativeId: 'newWordbook',
      alternatives: [
        {
          alternativeId: 'newWordbook',
          factIds: ['wordbookName', 'wordbookTitleEn'],
        },
        {
          alternativeId: 'existingWordbook',
          factIds: ['targetWordbook'],
        },
      ],
    },
    {
      groupId: 'targetScope',
      scope: 'purpose',
      operator: 'one_of',
      alternatives: [
        {
          alternativeId: 'explicitWords',
          factIds: ['targetWords'],
        },
        {
          alternativeId: 'selectByCriteria',
          factIds: ['requestedWordCount', 'selectionCriteria'],
        },
      ],
    },
    {
      groupId: 'trainingFormat',
      scope: 'scheme',
      operator: 'all_of',
      factIds: ['questionsPerWord', 'questionDistribution', 'readingLength', 'analysisDepth'],
    },
  ],
  factDefinitions: [
    {
      factId: 'targetWords',
      scope: 'purpose',
      displayName: '指定单词',
      description: '确定本次执行直接使用哪些基础词条；数量由解析并去重后的词条列表派生。',
      valueType: 'entity_ref_list',
      sortOrder: 10,
      askAfter: [],
      candidatePolicy: { source: 'none' },
      validation: {
        type: 'entity_ref_list',
        entityType: 'content_word',
        minItems: 1,
        maxItems: 500,
      },
      contextFactIds: [],
      consumers: ['target.explicitWords'],
    },
    {
      factId: 'wordListSource',
      scope: 'purpose',
      displayName: '现成词表出处',
      description:
        '只在运营人员明确要求按某本书、网站或机构材料的现成词表选词时填写：词表出处与使用依据。Agent 推荐或运营自行整理的词表不填写。',
      valueType: 'text',
      sortOrder: 15,
      askAfter: [],
      candidatePolicy: { source: 'none' },
      validation: { type: 'text', minLength: 1, maxLength: 1_000 },
      contextFactIds: [],
      consumers: ['target.wordListSource'],
    },
    {
      factId: 'requestedWordCount',
      scope: 'purpose',
      displayName: '单词数量',
      description: '控制系统需要按选词条件物化多少个基础词条。',
      valueType: 'number',
      sortOrder: 20,
      askAfter: [],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt: '根据用户描述和短训练生产成本建议合理的单词数量。',
        constraints: { minOptions: 2, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'number', min: 1, max: 500, integer: true },
      contextFactIds: [],
      consumers: ['target.requestedItemCount'],
    },
    {
      factId: 'selectionCriteria',
      scope: 'purpose',
      displayName: '选词方向',
      description: '在未指定具体词条时约束系统从基础词条库选择什么方向的内容。',
      valueType: 'text',
      sortOrder: 30,
      askAfter: ['requestedWordCount'],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt: '根据已确认的学习用途和用户描述，建议清晰、可执行的选词方向。',
        constraints: { minOptions: 2, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'text', minLength: 1, maxLength: 2_000 },
      contextFactIds: ['requestedWordCount', 'learningPurposes', 'purposeGuidance'],
      consumers: ['target.selectionCriteria'],
    },
    {
      factId: 'learningPurposes',
      scope: 'scheme',
      displayName: '学习用途',
      description:
        '本次要做的词本分别面向什么学习诉求，例如雅思词汇训练、日常英语；每个用途单独建一本词本和一条内容版本线。只有需要独立词本时才是用途，题目或阅读发生的场景属于内容场景。',
      valueType: 'string_list',
      sortOrder: 5,
      askAfter: [],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt:
          '先判断运营人员需要几本独立词本、各自面向什么学习诉求，整理成用途清单，优先沿用 get_scheme_context 返回的已登记用途；只描述题目或阅读场景的名称（例如日常生活、商务会议）应作为内容场景，不得建议为用途。无法判断时只追问这一点。',
        constraints: { minOptions: 2, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'string_list', minItems: 1, maxItems: 8, maxItemLength: 80 },
      contextFactIds: [],
      consumers: ['content.learningPurposes'],
    },
    {
      factId: 'purposeGuidance',
      scope: 'purpose',
      displayName: '用途说明',
      description:
        '说明该用途下内容覆盖的话题范围、文体和语言侧重，随方案冻结并指导选词和内容生成；不表示官方来源或评分标准。',
      valueType: 'text',
      sortOrder: 38,
      askAfter: [],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt:
          '根据已确认的学习用途起草一段用途说明，写明话题范围、文体和语言侧重；话题范围必须完整覆盖用户描述的全部范围，不得只取其中一部分。通常只给一个候选；确需多个候选时，每个都必须覆盖同一完整范围，只在文体或语言侧重上不同，不得把范围拆成互斥的子集。不得声称官方来源、真题或评分标准。',
        constraints: { minOptions: 1, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'text', minLength: 1, maxLength: 1_000 },
      contextFactIds: ['learningPurposes'],
      consumers: ['content.purposeGuidance'],
    },
    {
      factId: 'learningGoal',
      scope: 'purpose',
      displayName: '学习目标',
      description: '学完后能做到什么。',
      valueType: 'text',
      sortOrder: 40,
      askAfter: ['purposeGuidance'],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt:
          '结合已确认的学习用途和用途说明，把用户的要求整理为可观察、可审核的能力目标，覆盖用途说明的完整范围。通常只给一个候选；确需多个候选时，只在能力层次上不同，不得按话题把范围拆成互斥的子集。',
        constraints: { minOptions: 1, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'text', minLength: 1, maxLength: 2_000 },
      contextFactIds: ['learningPurposes', 'purposeGuidance'],
      consumers: ['content.goal'],
    },
    {
      factId: 'wordbookName',
      scope: 'purpose',
      displayName: '词本名称',
      description: '这本词本的中文名称。',
      valueType: 'text',
      sortOrder: 46,
      askAfter: ['learningGoal'],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt: `根据已确认的学习用途和学习目标建议简短的中文词本名称，不超过 ${WORDBOOK_NAME_MAX_LENGTH} 个字（含标点），名称会印在封面上；名称须供运营人员确认。`,
        constraints: { minOptions: 2, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'text', minLength: 1, maxLength: WORDBOOK_NAME_MAX_LENGTH },
      contextFactIds: ['learningPurposes', 'learningGoal'],
      consumers: ['wordbook.suggestedName'],
    },
    {
      factId: 'wordbookTitleEn',
      scope: 'purpose',
      displayName: '词本英文标题',
      description: '这本词本的英文标题。',
      valueType: 'text',
      sortOrder: 47,
      askAfter: ['wordbookName'],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt: `根据已确认的词本名称建议自然的英文标题，5–10 个单词，不超过 ${WORDBOOK_TITLE_EN_MAX_LENGTH} 个字符，标题会印在封面上；供运营人员确认。`,
        constraints: { minOptions: 2, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'text', minLength: 1, maxLength: WORDBOOK_TITLE_EN_MAX_LENGTH },
      contextFactIds: ['wordbookName'],
      consumers: ['wordbook.suggestedTitleEn'],
    },
    {
      factId: 'wordbookDescription',
      scope: 'purpose',
      displayName: '词本描述',
      description: '新词本的简短介绍；可选，在方案卡片中编辑确认，不单独追问。',
      valueType: 'text',
      sortOrder: 49,
      askAfter: ['learningGoal', 'learningScenes'],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt:
          '根据已确认的学习用途、目标、内容场景与明确的词本定位拟写不超过 40 字的中文介绍，以 wordbookDescription 的 suggestion 提供；用户明确提供描述时尊重原文。概括整本词本的预期定位，不把本批要求当成已完成的覆盖，不虚构场景数量或机构背书，不机械拼接要求。此项可选，不额外追问；已有目标词本时不建议改写其描述。',
        constraints: { minOptions: 2, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'text', minLength: 1, maxLength: WORDBOOK_DESCRIPTION_MAX_LENGTH },
      contextFactIds: ['learningPurposes', 'learningGoal', 'learningScenes', 'wordbookName'],
      consumers: ['wordbook.description'],
    },
    {
      factId: 'targetTheme',
      scope: 'purpose',
      displayName: '已有内容主题',
      description:
        '仅在明确沿用已有主题时填写主题名称；加入已有词本沿用其主题。未指定时根据已确认的内容场景提出新主题，在方案卡确认，不额外必填追问。',
      valueType: 'entity_ref',
      sortOrder: 47,
      askAfter: [],
      candidatePolicy: { source: 'none' },
      validation: { type: 'entity_ref', entityType: 'content_theme' },
      contextFactIds: ['learningScenes'],
      consumers: ['content.theme'],
    },
    {
      factId: 'targetWordbook',
      scope: 'purpose',
      displayName: '目标词本',
      description:
        '只在运营人员明确要求把词加入某本已有词本时填写：那本词本的名称。填写后不再需要新词本的名称和英文标题。',
      valueType: 'entity_ref',
      sortOrder: 48,
      askAfter: [],
      candidatePolicy: { source: 'none' },
      validation: { type: 'entity_ref', entityType: 'wordbook' },
      contextFactIds: [],
      consumers: ['wordbook.existing'],
    },
    {
      factId: 'difficulty',
      scope: 'purpose',
      displayName: '语言难度',
      description: '控制阅读、题干和解析的词汇与句法复杂度。',
      valueType: 'enum',
      sortOrder: 50,
      askAfter: ['learningGoal'],
      candidatePolicy: {
        source: 'static_enum',
        candidates: [
          { value: 'B1', label: 'B1', description: '高频词为主，句子直接，意思写明。' },
          { value: 'B2', label: 'B2', description: '常用词加常见书面语，观点和理由清楚。' },
          { value: 'C1', label: 'C1', description: '用词精确，句子较复杂，部分意思需要推断。' },
        ],
      },
      validation: { type: 'enum', values: ['B1', 'B2', 'C1'] },
      contextFactIds: ['learningGoal'],
      consumers: ['content.difficulty'],
    },
    {
      factId: 'questionsPerWord',
      scope: 'scheme',
      displayName: '每词题目数',
      description: '决定每个目标词生成多少道练习，并作为题型分配的动态总数。',
      valueType: 'number',
      sortOrder: 60,
      askAfter: [],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt: '根据学习目标、难度和单次训练时长建议每词题目数。',
        constraints: { minOptions: 2, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'number', min: 1, max: 100, integer: true },
      contextFactIds: [],
      consumers: ['content.questionsPerItem'],
    },
    {
      factId: 'questionDistribution',
      scope: 'scheme',
      displayName: '题型分配',
      description: '把每词题目总数分配到已注册题型，总和必须等于每词题目数。',
      valueType: 'allocation',
      sortOrder: 70,
      askAfter: ['questionsPerWord'],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt: '根据学习目标在四类已注册题型间分配题目总数。',
        constraints: { minOptions: 2, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: {
        type: 'allocation',
        keys: [
          'readingSingleChoice',
          'vocabularySingleChoice',
          'readingTrueFalse',
          'vocabularyTrueFalse',
        ],
        minEach: 0,
        maxEach: 100,
        totalFrom: { factId: 'questionsPerWord' },
      },
      contextFactIds: ['questionsPerWord'],
      consumers: ['content.questionDistribution'],
    },
    {
      factId: 'readingLength',
      scope: 'scheme',
      displayName: '阅读长度',
      description: '控制每篇主阅读的最少与最多英文词数。',
      valueType: 'number_range',
      sortOrder: 80,
      askAfter: ['questionsPerWord'],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt: '根据难度和训练时长建议主阅读词数范围。',
        constraints: { minOptions: 2, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'number_range', min: 50, max: 1_000, integer: true },
      contextFactIds: ['questionsPerWord'],
      consumers: ['content.readingLength'],
    },
    {
      factId: 'analysisDepth',
      scope: 'scheme',
      displayName: '解析程度',
      description: '控制答案依据、错误项说明和迁移提示的展开程度。',
      valueType: 'enum',
      sortOrder: 90,
      askAfter: ['questionsPerWord'],
      candidatePolicy: {
        source: 'static_enum',
        candidates: [
          { value: 'summary', label: '简要', description: '只保留核心依据。' },
          { value: 'standard', label: '标准', description: '覆盖答案和主要错误项。' },
          { value: 'detailed', label: '深入', description: '逐项解释并补充迁移提示。' },
        ],
      },
      validation: { type: 'enum', values: ['summary', 'standard', 'detailed'] },
      contextFactIds: ['questionsPerWord'],
      consumers: ['content.analysisDepth'],
    },
    {
      factId: 'learningScenes',
      scope: 'purpose',
      displayName: '内容场景',
      description:
        '限定原创阅读和题目发生的场景，例如日常生活或商务会议；只影响题材，不建词本，也不表示官方来源。',
      valueType: 'string_list',
      sortOrder: 100,
      askAfter: ['learningGoal'],
      candidatePolicy: {
        source: 'llm_suggest',
        suggestPrompt:
          '根据学习用途、用途说明和学习目标，给出一份完整覆盖用途说明全部范围的具体场景清单；每个场景是一个可以独立成文的具体业务或生活情境，不要用笼统的大类。场景数量按单词数量配置：大约每 10 个词一个场景，至少 6 个、最多 20 个。通常只给一个候选清单；确需多个候选时，每份清单都必须覆盖同一完整范围，不得把范围拆成互斥的子集。场景只作为语境，不得与学习用途使用同一名称。',
        constraints: { minOptions: 1, maxOptions: 4, mustIncludeCustom: true },
      },
      validation: { type: 'string_list', minItems: 1, maxItems: 20, maxItemLength: 120 },
      contextFactIds: ['learningPurposes', 'purposeGuidance', 'learningGoal', 'requestedWordCount'],
      consumers: ['content.scenes'],
    },
    {
      factId: 'optionalModules',
      scope: 'scheme',
      displayName: '附加模块',
      description: '选择内容标准允许的可选模块；未选择时不影响核心内容完整性。',
      valueType: 'multi_enum',
      sortOrder: 110,
      askAfter: ['analysisDepth'],
      candidatePolicy: {
        source: 'static_enum',
        candidates: [
          {
            value: 'morphology.v1',
            label: '构词分析',
            description: '增加词根、词缀和构词关系。',
          },
          {
            value: 'memory-strategy.v1',
            label: '记忆提示',
            description: '增加受控记忆与复习提示。',
          },
        ],
      },
      validation: {
        type: 'multi_enum',
        values: ['morphology.v1', 'memory-strategy.v1'],
        minItems: 0,
        maxItems: 2,
      },
      contextFactIds: ['analysisDepth'],
      consumers: ['content.optionalModules'],
    },
  ],
}

/**
 * Code-owned definition of the vocabulary training content type. Structure (fact types,
 * hard limits, dependencies and consumers) changes only with an application release;
 * operators may override the declared copy fields through the configuration resolver.
 */
export const vocabularyTrainingRecipeDefinition: GenerationRecipeDefinition = {
  recipeKey: VOCABULARY_TRAINING_RECIPE_KEY,
  intentKey: CONTENT_GENERATE_INTENT_KEY,
  label: '单词训练',
  promptOperationKeys: ['execution.recipe.vocabulary-training.generate'],
  defaultStrategy: defaultClarificationStrategy,
  requirementGroupLabels: {
    purposes: '学习用途',
    targetScope: '生成目标',
    purposeRequirements: '用途要求',
    wordbookDestination: '词本去向',
    trainingFormat: '训练形式',
  },
  createDefaultConfiguration: () =>
    vocabularyTrainingRecipeConfigurationSchema.parse({
      schemaVersion: 'vocabulary-training-capability.v1',
    }),
}
