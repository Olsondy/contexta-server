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
}
