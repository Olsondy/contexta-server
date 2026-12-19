import 'dotenv/config'
import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { db, sql } from '@/db/client'
import { adminUsers } from '@/db/schema/auth'
import { adminProgressionService } from '@/modules/learning-rewards/admin-progression-service'
import { listRewardRules, saveRewardRule } from '@/modules/learning-rewards/admin-rule-service'
import { planRewardParameters } from './reward-parameter-plan'

// Writes go through the admin Services, so validation, the no-downgrade check and audit logs are
// the same as saving in /dashboard/settings/parameters. Without --apply only the plan is printed.
const apply = process.argv.includes('--apply')
const email = process.env.REWARD_INIT_ADMIN_EMAIL?.trim().toLowerCase()
if (!email)
  throw new Error('REWARD_INIT_ADMIN_EMAIL is required; audit entries name this administrator')

try {
  const [admin] = await db
    .select({ id: adminUsers.id })
    .from(adminUsers)
    .where(
      and(eq(adminUsers.email, email), eq(adminUsers.role, 'admin'), eq(adminUsers.banned, false)),
    )
    .limit(1)
  if (!admin) throw new Error(`${email} is not an active administrator in this environment`)
  const actor = {
    adminUserId: admin.id,
    role: 'admin' as const,
    requestId: `reward-parameter-init-${randomUUID()}`,
  }

  const rules = await listRewardRules(actor)
  const progression = await adminProgressionService.list(actor)
  const plan = planRewardParameters(rules, progression)
  if (apply) {
    for (const rule of plan.rules) await saveRewardRule(rule, actor)
    if (plan.progression) await adminProgressionService.save(plan.progression, actor)
  }
  console.info(
    JSON.stringify(
      {
        mode: apply ? 'applied' : 'dry-run',
        requestId: actor.requestId,
        rulesToSave: plan.rules.map(
          (rule) => `${rule.questionType ?? 'global'}:${rule.eventCode}=${rule.amount}`,
        ),
        progressionToSave: plan.progression
          ? {
              levels: plan.progression.levels.length,
              forms: plan.progression.forms.map(
                (form) => `${form.buddyId}:${form.formId}=Lv${form.requiredLevel}`,
              ),
            }
          : null,
        kept: plan.kept,
        blocked: plan.blocked,
      },
      null,
      2,
    ),
  )
  if (plan.blocked.length > 0) process.exitCode = 1
} finally {
  await sql.end()
}
