import { redirect } from 'next/navigation'
import { ParameterSettingsWorkbench } from '@/components/parameter-settings-workbench'
import { getSystemTimeZone } from '@/lib/business-calendar'
import { createRequestId } from '@/lib/request-id'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminSession } from '@/modules/auth/service'
import { listBadgeCatalog } from '@/modules/learning-rewards/admin-badge-service'
import { listBuddyCatalog } from '@/modules/learning-rewards/admin-buddy-service'
import { listGoalConfiguration } from '@/modules/learning-rewards/admin-goal-service'
import { adminProgressionService } from '@/modules/learning-rewards/admin-progression-service'
import { listRewardRules } from '@/modules/learning-rewards/admin-rule-service'
import { listStoreSettings } from '@/modules/purchases/store-settings'
import {
  listAccentVoiceSettings,
  listStorageRouting,
  listSystemParameters,
  listTrialWordCount,
} from '@/modules/system-parameters/service'

export default async function ParameterSettingsPage() {
  const session = await requireAdminSession()
  if (
    !hasAdminPermission(session.user.role, {
      rewardRule: ['read'],
      buddyCatalog: ['read'],
      badgeCatalog: ['read'],
    })
  ) {
    redirect('/dashboard/forbidden')
  }
  const actor = {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
  const [
    rules,
    settings,
    buddies,
    badges,
    goals,
    systemParameters,
    storageRouting,
    accentVoiceSettings,
    trialWordCount,
    store,
  ] = await Promise.all([
    listRewardRules(actor),
    adminProgressionService.list(actor),
    listBuddyCatalog(actor),
    listBadgeCatalog(actor),
    listGoalConfiguration(actor),
    listSystemParameters(actor),
    listStorageRouting(actor),
    listAccentVoiceSettings(actor),
    listTrialWordCount(actor),
    listStoreSettings(actor),
  ])
  return (
    <ParameterSettingsWorkbench
      rules={rules}
      settings={settings}
      buddies={buddies}
      badges={badges}
      goals={goals}
      timeZone={getSystemTimeZone()}
      systemParameters={systemParameters}
      trialWordCount={trialWordCount}
      storageRouting={storageRouting}
      accentVoiceSettings={accentVoiceSettings}
      store={store}
    />
  )
}
