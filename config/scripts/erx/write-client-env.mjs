// Usage: node config/scripts/erx/write-client-env.mjs [test|prod]
// (or set ERX_ENV=test|prod). Writes plugins/0c-workbench/env.json, the only place the plugin
// worker reads the 0C URL from, so a packaged client carries its environment's URL with no setting.
import { writeErxClientEnvironment } from '../../erx/client-environment.mjs'

try {
  const value = process.argv[2] ?? process.env.ERX_ENV
  const environment = writeErxClientEnvironment(value)
  console.log(
    `[erx] client environment: ${environment.name} -> ${environment.apiBaseUrl} ` +
      '(plugins/0c-workbench/env.json)'
  )
} catch (error) {
  console.error(`[erx] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
