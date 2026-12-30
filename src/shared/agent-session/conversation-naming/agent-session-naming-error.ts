/** `failedAt` dates the run, so a repeat failure with the same message still republishes. */
export type AgentSessionNamingError = {
  message: string
  failedAt: number
  /** Names 0tan-authored copy; `message` stays English for older clients. */
  messageCode?: string
}
