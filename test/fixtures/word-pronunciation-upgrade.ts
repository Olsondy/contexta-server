import { readFile } from 'node:fs/promises'

type UpgradeSection = 'structure' | 'pronunciation-backfill' | 'accent-voices'

/** Exercise one section of the SQL operators run for an existing database. */
export async function readWordPronunciationUpgradeSql(section: UpgradeSection): Promise<string> {
  const script = await readFile('scripts/db/upgrade-word-pronunciation.sql', 'utf8')
  const sql = script
    .split(`-- section: ${section}\n`)[1]
    ?.split(/\n-- section: |\nCOMMIT;/u)[0]
    ?.trim()
  if (!sql) throw new Error(`Missing word pronunciation upgrade SQL: ${section}`)
  return sql
}
