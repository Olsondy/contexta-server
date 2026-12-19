import { stableQuestionPublicId } from '@/modules/content/generation/stable-content-ids'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'
import type {
  TtsDeliveryItem,
  TtsDeliveryReadiness,
  TtsDeliveryReasonCode,
} from '@/modules/content/tts/delivery-readiness'
import type { ReleaseContentSnapshot } from './contracts'

/** Audio preparation remains incomplete, but missing or outdated audio does not block publishing. */
export function isOptionalAudioGap(reason: TtsDeliveryItem['reason']): boolean {
  return reason === 'audio_missing' || reason === 'audio_stale'
}

export function releaseAudioBlockingReasons(
  delivery: TtsDeliveryReadiness,
): TtsDeliveryReasonCode[] {
  return delivery.reasons.filter((reason) => !isOptionalAudioGap(reason))
}

function audioBindingHash(entries: Array<[string, string | null]>): string {
  return stableGenerationHash(
    entries
      .filter(([, assetId]) => assetId !== null)
      .sort(([left], [right]) => left.localeCompare(right)),
  )
}

/** Compare actual slot bindings, including which question or accent owns each asset. */
export function snapshotAudioBindingHash(snapshot: ReleaseContentSnapshot): string {
  if (snapshot.schemaVersion === 'release-content-snapshot.v1') return audioBindingHash([])
  return audioBindingHash([
    ['word.pronunciation.uk', snapshot.card.pronunciation.britishAudioAssetId],
    ['word.pronunciation.us', snapshot.card.pronunciation.americanAudioAssetId],
    ['card.reading', snapshot.card.reading.audioAssetId],
    ...snapshot.questions.map((question): [string, string | null] => [
      `question.context:${question.questionId}`,
      question.context.audioAssetId,
    ]),
  ])
}

export function deliveryAudioBindingHash(
  revisionId: string,
  delivery: TtsDeliveryReadiness | undefined,
): string {
  return audioBindingHash(
    (delivery?.items ?? []).flatMap((item): Array<[string, string | null]> => {
      if (item.reason || !item.audioAssetId) return []
      if (item.slotKey !== 'question.context') return [[item.slotKey, item.audioAssetId]]
      if (!item.contentRef) throw new TypeError('题目音频缺少内容引用')
      return [
        [
          `question.context:${stableQuestionPublicId(revisionId, item.contentRef)}`,
          item.audioAssetId,
        ],
      ]
    }),
  )
}
