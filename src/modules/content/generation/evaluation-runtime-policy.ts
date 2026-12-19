export function isSchemeEvaluationRuntimeAllowed(environment: {
  APP_ENV: string
  CONTENT_GENERATION_MOCK: boolean
}): boolean {
  return environment.APP_ENV !== 'production' && environment.CONTENT_GENERATION_MOCK
}
