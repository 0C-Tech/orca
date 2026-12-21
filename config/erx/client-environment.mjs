// The 0C environment an ERX client talks to is fixed when the client is packaged:
// there is no client-side setting for it. The build must name its environment (ERX_ENV=test|prod)
// and the same value is baked into plugins/0c-workbench/env.json for the plugin worker.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const ERX_ENVIRONMENTS = Object.freeze({
  test: Object.freeze({ apiBaseUrl: 'https://test-hx.0tan.com' }),
  prod: Object.freeze({ apiBaseUrl: 'https://hx.0tan.com' })
})

/** Repository root (this file lives at config/erx/client-environment.mjs). */
export const ERX_REPO_ROOT = path.resolve(import.meta.dirname, '../..')

/** The generated file the plugin worker reads; not hand-edited and not committed. */
export const ERX_CLIENT_ENV_PATH = path.join(ERX_REPO_ROOT, 'plugins', '0c-workbench', 'env.json')

/**
 * Resolve `ERX_ENV` (test|prod) to the 0C API base URL baked into the build.
 * A missing or unknown value is refused: packaging must say which environment it is for.
 */
export function resolveErxClientEnvironment(value = process.env.ERX_ENV) {
  const name = String(value ?? '')
    .trim()
    .toLowerCase()
  if (!name) {
    throw new Error('ERX_ENV is required to build an ERX client: set ERX_ENV=test or ERX_ENV=prod')
  }
  const environment = ERX_ENVIRONMENTS[name]
  if (!environment) {
    throw new Error(
      `Unknown ERX_ENV "${String(value)}" (expected one of: ${Object.keys(ERX_ENVIRONMENTS).join(', ')})`
    )
  }
  return Object.freeze({
    name,
    apiBaseUrl: environment.apiBaseUrl,
    mcpUrl: `${environment.apiBaseUrl}/api/metadata/mcp`
  })
}

/** Write plugins/0c-workbench/env.json atomically and return the environment it names. */
export function writeErxClientEnvironment(value = process.env.ERX_ENV) {
  const environment = resolveErxClientEnvironment(value)
  const json = JSON.stringify(
    { environment: environment.name, apiBaseUrl: environment.apiBaseUrl },
    null,
    2
  )
  mkdirSync(path.dirname(ERX_CLIENT_ENV_PATH), { recursive: true })
  const temp = `${ERX_CLIENT_ENV_PATH}.${process.pid}.tmp`
  writeFileSync(temp, `${json}\n`)
  renameSync(temp, ERX_CLIENT_ENV_PATH)
  return environment
}
