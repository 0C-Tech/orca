import { describe, expect, it } from 'vitest'
import { resolveErxClientEnvironment } from '../../erx/client-environment.mjs'

describe('ERX client environment at build time', () => {
  it('maps test and prod to the fixed 0C URL', () => {
    expect(resolveErxClientEnvironment('test')).toMatchObject({
      name: 'test',
      apiBaseUrl: 'https://test-hx.0tan.com',
      mcpUrl: 'https://test-hx.0tan.com/api/metadata/mcp'
    })
    expect(resolveErxClientEnvironment(' PROD ')).toMatchObject({
      name: 'prod',
      apiBaseUrl: 'https://hx.0tan.com'
    })
  })

  it('refuses a missing or unknown environment', () => {
    expect(() => resolveErxClientEnvironment('')).toThrow(/ERX_ENV is required/)
    expect(() => resolveErxClientEnvironment('staging')).toThrow(/Unknown ERX_ENV/)
  })
})
