import type { ContentModule } from '@/modules/content/generation/content-modules/registry'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'

/** Hash a Revision's review content exactly as it is stored; pure so offline checks can reuse it. */
export function revisionContentHash(
  contentStandardRef: { standardKey: string; standardVersion: string },
  modules: readonly ContentModule[],
): string {
  return stableGenerationHash({ contentStandardRef, modules })
}
