import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultWebSearchConfig } from '@workspace/shared/capabilities'
import { requiresWebSettingsConfirmation, webSettingsConfirmation } from '../src/app/authorization-policy.ts'
import { normalizeWebSearchConfig } from '../src/capabilities/web/web-settings.ts'

test('web search config normalization is idempotent so confirmed and saved endpoints match', (): void => {
  const base = { credentialRef: 'SEARCH_KEY', model: 'search-model', maxTokens: 4096, maxUses: 5 }
  const trailing = normalizeWebSearchConfig({ ...base, baseURL: 'https://search.invalid//' })
  assert.equal(trailing.baseURL, 'https://search.invalid')
  assert.deepEqual(normalizeWebSearchConfig(trailing), trailing)
  const path = normalizeWebSearchConfig({ ...base, baseURL: 'https://search.invalid/v1///' })
  assert.equal(path.baseURL, 'https://search.invalid/v1')
  assert.deepEqual(normalizeWebSearchConfig(path), path)
  assert.throws(() => normalizeWebSearchConfig({ ...base, baseURL: 'https://search.invalid/?' }))
  assert.throws(() => normalizeWebSearchConfig({ ...base, baseURL: 'https://search.invalid/#' }))
})

test('web settings confirmations show changed limits and distinguish budget-only changes from endpoint changes', (): void => {
  const previous = defaultWebSearchConfig()
  assert.equal(requiresWebSettingsConfirmation(previous, previous, false), false)
  const limits = { ...previous, maxTokens: 2048, maxUses: 20 }
  assert.equal(requiresWebSettingsConfirmation(previous, limits, false), true)
  const budgetPrompt = webSettingsConfirmation(previous, limits, 'keep')
  assert.equal(budgetPrompt.title, '修改网页搜索限额')
  assert.match(budgetPrompt.detail, /最大输出 Token：4096 → 2048/)
  assert.match(budgetPrompt.detail, /单次最多搜索次数：5 → 20/)
  assert.match(budgetPrompt.detail, /按新的额度限制/)
  const endpoint = { ...previous, baseURL: 'https://other.invalid/v1' }
  const endpointPrompt = webSettingsConfirmation(previous, endpoint, 'clear-on-binding-change')
  assert.equal(endpointPrompt.title, '修改网页搜索服务端点')
  assert.match(endpointPrompt.detail, /https:\/\/api\.deepseek\.com\/anthropic\/v1 → https:\/\/other\.invalid\/v1/)
  assert.match(endpointPrompt.detail, /最大输出 Token：4096 → 4096/)
})
