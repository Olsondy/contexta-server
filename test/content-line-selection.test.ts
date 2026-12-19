import { describe, expect, it } from 'vitest'
import {
  contentLineIds,
  pruneSelection,
  selectLine,
  selectWord,
  wordSelectionState,
} from '@/components/content-line-selection'
import type { WordPurposeContent } from '@/modules/content/service'

const line = (revisionId: string, hasContent = true) =>
  ({ revisionId, hasContent }) as WordPurposeContent
const numerical = {
  id: 'numerical',
  archivedAt: null,
  purposes: [line('academic'), line('daily'), line('pending', false)],
}
const flight = { id: 'flight', archivedAt: null, purposes: [line('flight-line')] }
const bare = { id: 'bare', archivedAt: null, purposes: [] }

describe('content line selection', () => {
  it('chooses only content lines that have text', () => {
    expect(contentLineIds(numerical)).toEqual(['academic', 'daily'])
  })

  it('takes one theme of a word alongside a whole other word', () => {
    let selection = selectWord({}, 'flight', contentLineIds(flight), true)
    selection = selectLine(selection, 'numerical', 'daily', true)
    expect(Object.values(selection).flat()).toEqual(['flight-line', 'daily'])
    expect(wordSelectionState(selection, 'numerical', contentLineIds(numerical))).toEqual({
      checked: false,
      indeterminate: true,
    })
  })

  it('shows a word as chosen once every line is chosen, and drops it with its last line', () => {
    const lines = contentLineIds(numerical)
    let selection = selectLine({}, 'numerical', 'academic', true)
    selection = selectLine(selection, 'numerical', 'daily', true)
    expect(wordSelectionState(selection, 'numerical', lines)).toEqual({
      checked: true,
      indeterminate: false,
    })
    selection = selectWord(selection, 'numerical', lines, true)
    selection = selectLine(selection, 'numerical', 'academic', false)
    selection = selectLine(selection, 'numerical', 'daily', false)
    expect(selection).toEqual({})
  })

  it('lets a word without content be chosen on its own', () => {
    const selection = selectWord({}, 'bare', contentLineIds(bare), true)
    expect(wordSelectionState(selection, 'bare', [])).toEqual({
      checked: true,
      indeterminate: false,
    })
    expect(pruneSelection(selection, [bare])).toBe(selection)
  })

  it('keeps the selection within the listed lines and unarchived words', () => {
    const selection = {
      numerical: ['academic', 'gone'],
      flight: ['flight-line'],
      missing: [],
      gone: ['old'],
    }
    expect(
      pruneSelection(selection, [
        numerical,
        { ...flight, archivedAt: new Date() },
        { id: 'gone', archivedAt: null, purposes: [line('new')] },
      ]),
    ).toEqual({ numerical: ['academic'] })
  })
})
