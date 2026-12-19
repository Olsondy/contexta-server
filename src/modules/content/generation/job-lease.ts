/** A superseded/explicitly cancelled claim must never write to the replacement attempt. */
export class GenerationJobLeaseLostError extends Error {
  constructor() {
    super('Generation Job lock is no longer owned')
    this.name = 'GenerationJobLeaseLostError'
  }
}
