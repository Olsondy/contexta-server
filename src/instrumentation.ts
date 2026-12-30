export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { initializeBusinessCalendarRuntime } = await import('@/modules/business-calendar/runtime')
  await initializeBusinessCalendarRuntime()
  const { registerProductionLearningFactsReleaseParticipants } = await import(
    '@/modules/learning-facts/production'
  )
  registerProductionLearningFactsReleaseParticipants()
  // A malformed User Agreement must stop the server rather than reach learners (ADR 0102).
  const { loadCurrentUserAgreement } = await import('@/modules/user-agreements/document')
  loadCurrentUserAgreement()
  if (process.env.NEXT_PHASE !== 'phase-production-build') {
    const { getServerEnvironment } = await import('@/config/env')
    const environment = getServerEnvironment().APP_ENV
    if (environment !== 'local') {
      const { logger } = await import('@/lib/logger')
      try {
        const { interruptExpiredChecks } = await import(
          '@/modules/content-transfer/import-repository'
        )
        await interruptExpiredChecks(environment)
      } catch (error) {
        logger.error({ err: error }, 'Unable to reconcile content checks at startup')
      }
    }
    if (environment === 'local' || environment === 'test') {
      const { reconcileExportsAtStartup } = await import('@/modules/content-transfer/repository')
      await reconcileExportsAtStartup(environment)
    }
  }
}
