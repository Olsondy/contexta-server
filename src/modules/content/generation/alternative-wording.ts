/**
 * Operator-facing wording for one-of requirement groups, built from the member Facts' display
 * names so that the follow-up and the clarification card always use the same terms. Pure and
 * free of server dependencies: the admin copy editor previews the same sentence.
 */
export type AlternativeWordingGroup = {
  alternatives: ReadonlyArray<{ factIds: readonly string[] }>
}

type FactName = (factId: string) => string

function alternativeNames(group: AlternativeWordingGroup, nameOf: FactName, joiner: string) {
  return group.alternatives.map((alternative) => alternative.factIds.map(nameOf).join(joiner))
}

/** Asked when none of the paths has been answered, e.g. 请提供指定单词，或者说明单词数量和选词方向。 */
export function alternativeFollowUpText(group: AlternativeWordingGroup, nameOf: FactName): string {
  const [first, ...rest] = alternativeNames(group, nameOf, '和')
  return `请提供${first}${rest.map((names) => `，或者说明${names}`).join('')}。`
}

/** Reported when one scope answered more than one path, e.g. 指定单词与单词数量、选词方向只能二选一 */
export function alternativeConflictText(group: AlternativeWordingGroup, nameOf: FactName): string {
  const names = alternativeNames(group, nameOf, '、')
  return names.length === 2
    ? `${names[0]}与${names[1]}只能二选一`
    : `${names.join('；')}只能选择其一`
}
