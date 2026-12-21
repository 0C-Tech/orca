import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'

// Why: recognizing a manually started agent must not register a 0tan launcher.
export type TerminalAgent = TuiAgent | 'dsb'
