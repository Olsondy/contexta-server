import { createHash } from 'node:crypto'

/**
 * Code-owned writing assignment for one word. Words of a batch are generated independently and
 * never see each other's output, so without an assignment every call receives the same prompt and
 * converges on the same story. The scene rotates by the word's position in the frozen selection;
 * every other dimension is drawn from the word within its content line (purpose and theme), so a
 * retry keeps the same card while the same word in another wordbook gets a different one. The
 * card also assigns every question of the frozen distribution its writing style, context form,
 * viewpoint, opening move and, for true/false questions, the answer. Vocabulary questions are
 * also given the sense they test, by rank, because the senses are only listed in the same call.
 */

const GENRES = [
  '第三人称叙事',
  '第一人称经历',
  '新闻报道',
  '说明文',
  '对话',
  '邮件或书信',
  '通知或公告',
  '访谈问答',
  '评论或观点',
  '案例分析',
  '指南或操作说明',
  '虚构人物或机构介绍',
  '报告或会议纪要摘要',
  '评测或体验分享',
] as const

const PROGRESSIONS = [
  '问题 → 解决',
  '误会 → 澄清',
  '两个选项 → 权衡取舍',
  '原计划 → 变化 → 调整',
  '数据或结果 → 解读 → 判断',
  '经历 → 反思',
  '建议 → 说服',
  '过去 → 现在（前后对比）',
  '原因 → 结果',
  '步骤 → 注意事项',
  '观点 → 反方意见 → 回应',
  '意外事件 → 应对',
] as const

/**
 * A broad move collapses into one stock sentence because each word is written alone: "a time
 * point" became the same clock-and-weekday opener and "a number" the same counting opener across
 * a book (#237). Those moves are split into structural variants; descriptions name structure only,
 * never English words, because the model copies quoted words into every reading.
 */
const OPENINGS = [
  '以具体场景描写开头',
  '以一个是非问句开头',
  '以一个询问原因的问句开头',
  '以一句引语或对话开头',
  '以一个变化或比例开头',
  '以一个具体事实开头，数字放在句中而不放在句首',
  '以结论或结果开头',
  '以与另一件事的先后关系开头，不写钟点',
  '以季节、学期或项目阶段开头，不写钟点',
  '以某件事已经持续了多久开头，不写钟点',
] as const

const INDUSTRIES = [
  '医疗健康',
  '食品与农业',
  '物流运输',
  '零售电商',
  '制造',
  '教育培训',
  '文化艺术',
  '体育健身',
  '旅游酒店',
  '能源环保',
  '科技软件',
  '公共服务',
] as const

const NAMES = [
  'Amara',
  'Tomás',
  'Aiko',
  'Ravi',
  'Elena',
  'Kofi',
  'Hana',
  'Marcus',
  'Lucía',
  'Kenji',
  'Priya',
  'Daniel',
  'Fatima',
  'Oliver',
  'Mei',
  'Ahmed',
  'Sofia',
  'Jonas',
  'Leila',
  'Mateo',
  'Nadia',
  'Sanjay',
  'Chloe',
  'Diego',
  'Yuki',
  'Grace',
  'Omar',
  'Ingrid',
  'Tariq',
  'Wen',
  'Ana',
  'Felix',
  'Zara',
  'Rohan',
  'Clara',
  'Emeka',
  'Sven',
  'Isabel',
  'Hamid',
  'Noor',
] as const

const ATTITUDE_STYLE = '态度判断（问说话人或作者对某件事的态度）'

/**
 * The attitude an attitude question asks for. Left open, each model settles on its own habit and
 * the correct option reads the same across a whole book (#52).
 */
const ATTITUDES = [
  '明确支持（认可并说明理由，不附保留）',
  '支持但有保留（总体认可，同时指出一处不足或条件）',
  '怀疑（认为证据或理由不足，暂不接受）',
  '反对（明确不认同，并说明理由）',
  '中立（客观介绍不同看法，自己不表态）',
] as const

/** Question writing styles per slot of the frozen question distribution. */
const READING_SINGLE_CHOICE_STYLES = [
  '信息匹配（问语境中某人或某事的说法或情况，正确项必须换一种措辞改写原文，不得照搬原句）',
  '主旨概括（问这段语境主要在讲什么）',
  '细节定位（问语境中的一个具体信息，如数字、时间、条件或对象）',
  '推断（问语境没有直接说出、但能由原文推出的信息）',
  '因果关系（问某个结果的原因，或某个做法带来的结果）',
  ATTITUDE_STYLE,
  '写作目的（问说话人为什么说这段话或为什么提到某一点）',
] as const

const VOCABULARY_SINGLE_CHOICE_STYLES = [
  '语境释义（问目标词在本句中的意思，选项是四个英文释义）',
  '同义替换（问哪个词或短语可以替换目标词且句意不变）',
  '摘要填空（题干把语境改写成一句带空格的摘要，空格对应目标词的意思，选项是可以填入的词或短语）',
  '近义辨析（选项是意思相近的词或短语，问哪个最贴合目标词在本句中的意思和语气）',
  '用词意图（问说话人在这里用目标词想表达的态度或意图）',
] as const

/** How a false statement departs from its context. */
const FALSE_STATEMENT_CHANGES = [
  '程度（改变程度或幅度，如逐步改成迅速）',
  '时间或顺序（改变发生的时间或先后顺序）',
  '范围（在全部与部分、总是与有时之间改动）',
  '因果（颠倒或替换原因与结果）',
  '主体（换掉做事、说话或受影响的人或对象）',
  '条件（去掉或改变成立的前提条件）',
] as const

const TRUE_STATEMENT_WRITING = '换一种说法表达与语境相同的意思，不得照抄原句'

const CONTEXT_FORMS = [
  '邮件片段',
  '聊天消息',
  '会议发言',
  '新闻报道片段',
  '产品说明',
  '通知公告',
  '客户评价',
  '报告摘录',
  '电话留言',
  '采访回答',
  '操作指引',
  '日程或计划安排',
  '合同或条款摘录',
  '社交媒体帖子',
] as const

/** Context forms too close to the reading's genre are left out for that word's questions. */
const FORMS_LIKE_GENRE: Partial<Record<(typeof GENRES)[number], readonly string[]>> = {
  邮件或书信: ['邮件片段'],
  通知或公告: ['通知公告'],
  新闻报道: ['新闻报道片段'],
  访谈问答: ['采访回答'],
  指南或操作说明: ['操作指引'],
  报告或会议纪要摘要: ['报告摘录', '会议发言'],
  评测或体验分享: ['客户评价'],
  对话: ['聊天消息'],
}

/**
 * How a question context opens. Without it the model answers each form and viewpoint with the same
 * stock opener across words, such as "In response to your…" or "Looking back at…".
 */
const CONTEXT_OPENINGS = [
  '直接陈述发生的事或结果',
  '以地点开头，不用钟点开头',
  '以数量或变化开头，不用钟点开头',
  '以人物的一个具体动作开头',
  '以一句直接引语开头',
  '以一个疑问开头',
  '以条件或前提开头',
  '以对比或转折开头',
  '以一个具体的物品、文件或设施作主语开头',
] as const

const VIEWPOINTS = [
  '发起方（提出请求、问题或计划的一方）',
  '回应方（答复、处理或解释的一方）',
  '内部同事之间',
  '上级与下级之间',
  '旁观的第三方（记录或报道这件事）',
  '事后回顾（总结已经发生的事）',
] as const

export type QuestionDistribution = {
  readingSingleChoice: number
  vocabularySingleChoice: number
  readingTrueFalse: number
  vocabularyTrueFalse: number
}

const QUESTION_SLOTS = [
  { slot: 'readingSingleChoice', label: '阅读单选', styles: READING_SINGLE_CHOICE_STYLES },
  { slot: 'vocabularySingleChoice', label: '词汇单选', styles: VOCABULARY_SINGLE_CHOICE_STYLES },
  { slot: 'readingTrueFalse', label: '阅读判断', styles: null },
  { slot: 'vocabularyTrueFalse', label: '词汇判断', styles: null },
] as const

export type QuestionAssignment = {
  position: number
  label: string
  /** Writing style of a single-choice question. */
  style?: string
  /** Attitude the correct option of an attitude question expresses. */
  attitude?: string
  /** Assigned answer and statement writing of a true/false question. */
  trueFalse?: { answer: boolean; writing: string }
  contextForm: string
  viewpoint: string
  opening: string
  /** Only when the purpose has more than one scene. */
  scene?: string
}

/**
 * Vocabulary question positions split by the sense they test: `main` always tests sense 1;
 * `secondary`, in drawn order, takes senses 2, 3, … and wraps when the word lists fewer.
 */
export type SenseSlots = { main: number[]; secondary: number[] }

export type CreationCard = {
  scene: string
  genre: string
  progression: string
  names: string[]
  opening: string
  industry: string
  questions: QuestionAssignment[]
  senseSlots: SenseSlots
}

/** Marks a frozen prompt whose card assigns senses, so validation only holds those runs to it. */
export const SENSE_ALLOCATION_HEADING = '词汇题考查的义项'

/**
 * Vocabulary questions per listed sense, in sense order: one sense takes every question; with
 * more, the main sense takes at least half and the rest go one each to senses 2, 3, …, wrapping
 * back to sense 2. Senses past the available questions get none.
 */
export function senseQuestionCounts(vocabularyQuestions: number, senses: number): number[] {
  if (senses <= 0) return []
  const counts = Array.from({ length: senses }, () => 0)
  if (senses === 1) {
    counts[0] = vocabularyQuestions
    return counts
  }
  const main = Math.ceil(vocabularyQuestions / 2)
  counts[0] = main
  for (let index = 0; index < vocabularyQuestions - main; index += 1) {
    const rank = 1 + (index % (senses - 1))
    counts[rank] = (counts[rank] ?? 0) + 1
  }
  return counts
}

function senseRankOf(slots: SenseSlots, senses: number, position: number): number {
  const index = slots.secondary.indexOf(position)
  return index < 0 || senses === 1 ? 1 : 2 + (index % (senses - 1))
}

function draw(seed: string, dimension: string): number {
  return createHash('sha256').update(`${dimension}:${seed}`).digest().readUInt32BE(0)
}

function pick<T>(pool: readonly T[], seed: string, dimension: string): T {
  return pool[draw(seed, dimension) % pool.length] as T
}

function pickNames(seed: string): string[] {
  const roll = draw(seed, 'cast') % 10
  // About three in ten readings carry no named person; the rest name one or two people.
  if (roll < 3) return []
  const first = draw(seed, 'name.1') % NAMES.length
  if (roll < 7) return [NAMES[first] as string]
  const offset = 1 + (draw(seed, 'name.2') % (NAMES.length - 1))
  return [NAMES[first] as string, NAMES[(first + offset) % NAMES.length] as string]
}

function shuffled<T extends string>(pool: readonly T[], seed: string, dimension: string): T[] {
  return [...pool].sort(
    (left, right) =>
      draw(seed, `${dimension}:${left}`) - draw(seed, `${dimension}:${right}`) ||
      left.localeCompare(right),
  )
}

/**
 * Walks a shuffled pool in order; a longer run reshuffles the pool for every further round and
 * never places the same item twice in a row.
 */
function sequence<T extends string>(
  pool: readonly T[],
  count: number,
  seed: string,
  dimension: string,
): T[] {
  const result: T[] = []
  for (let round = 0; result.length < count; round += 1) {
    const next = shuffled(pool, seed, `${dimension}:${round}`)
    if (next.length > 1 && next[0] === result.at(-1)) {
      ;[next[0], next[1]] = [next[1] as T, next[0] as T]
    }
    result.push(...next)
  }
  return result.slice(0, count)
}

/** True and false answers differ by at most one within a word; the order is drawn. */
function trueFalseAnswers(count: number, seed: string): boolean[] {
  const trues = Math.floor(count / 2) + (count % 2 === 1 ? draw(seed, 'tf.extra') % 2 : 0)
  const answers = Array.from({ length: count }, (_, index) => index < trues)
  return answers
    .map((answer, index) => ({ answer, order: draw(seed, `tf.order:${index}`) }))
    .sort((left, right) => left.order - right.order)
    .map((item) => item.answer)
}

/**
 * Follows the word's position, so neighbouring words differ. Each round of five starts one later,
 * which keeps an attitude from always meeting the same scene.
 */
function attitudeAt(wordPosition: number, index: number): string {
  const round = Math.floor(wordPosition / ATTITUDES.length)
  return ATTITUDES[(wordPosition + round + index) % ATTITUDES.length] as string
}

function assignQuestions(input: {
  seed: string
  genre: (typeof GENRES)[number]
  scenes: readonly string[]
  wordPosition: number
  distribution: QuestionDistribution
}): QuestionAssignment[] {
  const total = QUESTION_SLOTS.reduce((sum, { slot }) => sum + input.distribution[slot], 0)
  const excluded = new Set(FORMS_LIKE_GENRE[input.genre] ?? [])
  const forms = sequence(
    CONTEXT_FORMS.filter((form) => !excluded.has(form)),
    total,
    input.seed,
    'question.form',
  )
  const viewpoints = sequence(VIEWPOINTS, total, input.seed, 'question.viewpoint')
  const openings = sequence(CONTEXT_OPENINGS, total, input.seed, 'question.opening')
  const trueFalseCount =
    input.distribution.readingTrueFalse + input.distribution.vocabularyTrueFalse
  const answers = trueFalseAnswers(trueFalseCount, input.seed)
  const falseChanges = sequence(
    FALSE_STATEMENT_CHANGES,
    answers.filter((answer) => !answer).length,
    input.seed,
    'question.falseChange',
  )
  const questions: QuestionAssignment[] = []
  let trueFalseIndex = 0
  let falseIndex = 0
  let attitudeIndex = 0
  for (const { slot, label, styles } of QUESTION_SLOTS) {
    const count = input.distribution[slot]
    const slotStyles = styles ? sequence(styles, count, input.seed, `question.style.${slot}`) : []
    for (let index = 0; index < count; index += 1) {
      const position = questions.length + 1
      let trueFalse: QuestionAssignment['trueFalse']
      if (!styles) {
        const answer = answers[trueFalseIndex] as boolean
        trueFalseIndex += 1
        const writing = answer ? TRUE_STATEMENT_WRITING : (falseChanges[falseIndex] as string)
        if (!answer) falseIndex += 1
        trueFalse = { answer, writing }
      }
      const style = slotStyles[index]
      let attitude: string | undefined
      if (style === ATTITUDE_STYLE) {
        attitude = attitudeAt(input.wordPosition, attitudeIndex)
        attitudeIndex += 1
      }
      questions.push({
        position,
        label,
        ...(style ? { style } : {}),
        ...(attitude ? { attitude } : {}),
        ...(trueFalse ? { trueFalse } : {}),
        contextForm: forms[position - 1] as string,
        viewpoint: viewpoints[position - 1] as string,
        opening: openings[position - 1] as string,
        ...(input.scenes.length > 1
          ? {
              scene: input.scenes[(input.wordPosition + position) % input.scenes.length] as string,
            }
          : {}),
      })
    }
  }
  return questions
}

/** Which vocabulary questions test secondary senses is drawn per word, not fixed by position. */
function assignSenseSlots(questions: readonly QuestionAssignment[], seed: string): SenseSlots {
  const vocabulary = questions
    .filter((question) => question.label === '词汇单选' || question.label === '词汇判断')
    .map((question) => question.position)
    .sort(
      (left, right) =>
        draw(seed, `sense.slot:${left}`) - draw(seed, `sense.slot:${right}`) || left - right,
    )
  const mainCount = Math.ceil(vocabulary.length / 2)
  return {
    main: vocabulary.slice(0, mainCount).sort((left, right) => left - right),
    secondary: vocabulary.slice(mainCount),
  }
}

export function assignCreationCard(input: {
  wordId: string
  /** The word's content line, such as purpose code and theme id; stable across retries. */
  contentLine: string
  selectionWordIds: readonly string[]
  scenes: readonly string[]
  /** The frozen per-word question distribution. */
  questionDistribution: QuestionDistribution
}): CreationCard {
  const position = input.selectionWordIds.indexOf(input.wordId)
  if (position < 0) throw new Error('当前词条不属于冻结 Selection Snapshot')
  if (input.scenes.length === 0) throw new Error('学习用途没有已确认的内容场景')
  const seed = `${input.contentLine}:${input.wordId}`
  const genre = pick(GENRES, seed, 'genre')
  const questions = assignQuestions({
    seed,
    genre,
    scenes: input.scenes,
    wordPosition: position,
    distribution: input.questionDistribution,
  })
  return {
    scene: input.scenes[position % input.scenes.length] as string,
    genre,
    progression: pick(PROGRESSIONS, seed, 'progression'),
    names: pickNames(seed),
    opening: pick(OPENINGS, seed, 'opening'),
    industry: pick(INDUSTRIES, seed, 'industry'),
    questions,
    senseSlots: assignSenseSlots(questions, seed),
  }
}

function positionList(positions: readonly number[]): string {
  return [...positions].sort((left, right) => left - right).join('、')
}

/** One line per listed sense count, up to the count where every vocabulary question is spent. */
function renderSenseSlots(slots: SenseSlots): string[] {
  const all = [...slots.main, ...slots.secondary]
  if (all.length === 0) return []
  const heading = `${SENSE_ALLOCATION_HEADING}（按 lexical.senses 的 position 顺序计数，第 1 个是主义项；每道词汇题的 senseKey 写所考义项的 senseKey，语境和学习支持都体现该义项）：`
  if (slots.secondary.length === 0) {
    return [heading, `- 第 ${positionList(all)} 题考第 1 个义项`]
  }
  const lines = [heading, `- 只列出 1 个义项时：第 ${positionList(all)} 题都考第 1 个义项`]
  const widest = slots.secondary.length + 1
  for (let senses = 2; senses <= widest; senses += 1) {
    const byRank = new Map<number, number[]>()
    for (const position of all) {
      const rank = senseRankOf(slots, senses, position)
      byRank.set(rank, [...(byRank.get(rank) ?? []), position])
    }
    const parts = [...byRank.entries()]
      .sort(([left], [right]) => left - right)
      .map(([rank, positions]) => `第 ${positionList(positions)} 题考第 ${rank} 个义项`)
    lines.push(
      senses === widest
        ? `- 列出 ${senses} 个或更多义项时：${parts.join('；')}；更多的义项不出题`
        : `- 列出 ${senses} 个义项时：${parts.join('；')}`,
    )
  }
  return lines
}

function renderQuestion(question: QuestionAssignment): string {
  const parts = [`第 ${question.position} 题`, question.label]
  if (question.style) parts.push(`写法：${question.style}`)
  if (question.attitude) parts.push(`态度：${question.attitude}`)
  if (question.trueFalse) {
    parts.push(`答案：${question.trueFalse.answer ? '正确（true）' : '错误（false）'}`)
    parts.push(
      question.trueFalse.answer
        ? `陈述写法：${question.trueFalse.writing}`
        : `陈述改动：${question.trueFalse.writing}`,
    )
  }
  if (question.scene) parts.push(`内容场景：${question.scene}`)
  parts.push(`语境形式：${question.contextForm}`)
  parts.push(`视角：${question.viewpoint}`)
  parts.push(`开头方式：${question.opening}`)
  return `- ${parts.join('｜')}`
}

const ATTITUDE_RULE =
  '态度判断题的语境、正确项和解析都体现分配的态度，并能在语境中找到依据；除 B1 外，语境里不直接说出表示支持、反对、怀疑或中立的词，让读者从理由和措辞中判断。其余选项写成不同的态度，具体程度与正确项相当，只有一项成立。说话人评价的对象可以是别人的做法；态度与视角搭不上时，以态度为准，视角取最接近的。'

export function renderCreationCard(card: CreationCard): string {
  return [
    '本词创作卡（主阅读必须遵守；与冻结 Scheme 冲突时以 Scheme 为准，不得越出其范围）：',
    `- 内容场景：${card.scene}`,
    `- 篇章类型（参考）：${card.genre}；如果用途说明限定了文体，改用其中最接近的一种`,
    `- 推进方式：${card.progression}；如果内容场景本身规定了论证或推进结构，以内容场景为准`,
    card.names.length
      ? `- 人物：只使用 ${card.names.join('、')} 作为具名人物`
      : '- 人物：不使用具名人物',
    `- 开头方式：${card.opening}`,
    `- 行业视角（参考）：在内容场景范围内结合「${card.industry}」取材；无法结合时忽略此项`,
    '',
    '本词题目分配（题目 position 与下列题号一致，逐题遵守；题型数量仍以冻结 Scheme 为准）：',
    ...card.questions.map(renderQuestion),
    ...renderSenseSlots(card.senseSlots),
    ...(card.questions.some((question) => question.attitude) ? [ATTITUDE_RULE] : []),
    '题目语境落在已确认的内容场景中，按分配的语境形式、视角和开头方式写作；几项搭不上时，先保证内容场景和语境形式，视角和开头方式取最接近的，整段只讲一件事。长度仍服从题型要求；不沿用主阅读的故事和人物，不照搬或改写主阅读的句子，不同题目之间也不共用情境、人物或开头句式。语境第一句按分配的开头方式直接进入内容，开头方式只规定写法，不规定用词，同一个词的各题语境首个英文单词互不相同；不用寒暄或套话开场（如 In response to…、Looking back…、Thanks for asking…、I’m returning your call…）；视角只决定谁在说话，不决定第一句怎么写。语境形式只决定文字样式：邮件、留言等片段直接从正文截取，不写称呼语和落款。判断题的 prompt 与 promptZh 只写可以判断对错的陈述句，不写成问句。答案必须是分配的答案：分配为正确时，陈述必须与语境相符；分配为错误时，陈述必须与语境不符。写完按语境核对一遍，对不上就改陈述，不改答案。explanationZh 以“陈述正确。”或“陈述错误。”开头，按语境如实判断，再说明依据。',
  ].join('\n')
}
