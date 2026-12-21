/** `orca open` launches carry this so 0tan shows its window without taking the foreground. */
export const BACKGROUND_OPEN_ARG = '--orca-background-open'

export function argvRequestsBackgroundOpen(argv: readonly string[]): boolean {
  return argv.includes(BACKGROUND_OPEN_ARG)
}
