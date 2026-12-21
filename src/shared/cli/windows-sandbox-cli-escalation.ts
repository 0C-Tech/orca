/** Codex's Windows sandbox account cannot read 0tan's install (#49301) or its runtime metadata (#56562),
 *  so its shell cannot run the CLI or reach 0tan. `laterCommand` names the command the agent most needs
 *  to keep working, such as worker_done. */
export function windowsSandboxCliEscalationRule(cli: string, laterCommand: string): string {
  return `On Windows, if a sandboxed shell reports \`${cli}\` as not recognized or access denied before 0tan itself runs, or \`${cli}\` reports permission denied reading 0tan runtime metadata or connecting to 0tan, the sandbox cannot reach 0tan: re-run that command, and later \`${cli}\` commands including ${laterCommand}, with escalated permissions.`
}
