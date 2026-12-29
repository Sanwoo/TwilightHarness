import assert from 'node:assert/strict'
import { test } from 'node:test'
import { proxyForUrl, resolveOutboundProxy, type OutboundProxyIssue } from '../src/platform/network/outbound-proxy.ts'

test('outbound proxy resolves schemes, no_proxy rules and loopback bypass', () => {
  const issues: OutboundProxyIssue[] = []
  const policy = resolveOutboundProxy(
    {
      http_proxy: 'http://proxy.local:8080',
      https_proxy: 'socks5://unsupported:1080',
      all_proxy: 'http://all.local:3128',
      no_proxy: 'example.com, api.other.test:8443, .internal',
    },
    (issue) => issues.push(issue),
  )
  assert.deepEqual(policy, { httpProxy: 'http://proxy.local:8080', noProxy: 'example.com, api.other.test:8443, .internal' })
  assert.deepEqual(issues, [{ variable: 'https_proxy', reason: 'unsupported_protocol' }])
  assert.equal(proxyForUrl(policy, new URL('https://public.test')), undefined)
  assert.equal(proxyForUrl(policy, new URL('http://public.test')), 'http://proxy.local:8080')
  assert.equal(proxyForUrl(policy, new URL('http://example.com')), undefined)
  assert.equal(proxyForUrl(policy, new URL('http://deep.example.com')), undefined)
  assert.equal(proxyForUrl(policy, new URL('http://api.other.test:8443')), undefined)
  assert.equal(proxyForUrl(policy, new URL('http://api.other.test:9443')), 'http://proxy.local:8080')
  assert.equal(proxyForUrl(policy, new URL('http://service.internal')), undefined)
  assert.equal(proxyForUrl(policy, new URL('http://localhost')), undefined)
  assert.equal(proxyForUrl(policy, new URL('http://127.0.0.2')), undefined)
  assert.equal(proxyForUrl(policy, new URL('http://[::1]')), undefined)
})

test('all_proxy supplies both schemes and invalid proxies stay direct', () => {
  assert.deepEqual(resolveOutboundProxy({ all_proxy: 'http://all.local:3128' }), {
    httpProxy: 'http://all.local:3128',
    httpsProxy: 'http://all.local:3128',
    noProxy: '',
  })
  const invalidIssues: OutboundProxyIssue[] = []
  const invalid = resolveOutboundProxy({ http_proxy: 'ftp://proxy:21' }, (issue) => invalidIssues.push(issue))
  assert.deepEqual(invalid, { noProxy: '' })
  assert.deepEqual(invalidIssues, [{ variable: 'http_proxy', reason: 'unsupported_protocol' }])
  assert.equal(proxyForUrl(invalid, new URL('http://public.test')), undefined)
  const malformedIssues: OutboundProxyIssue[] = []
  assert.deepEqual(
    resolveOutboundProxy({ all_proxy: 'not a url' }, (issue) => malformedIssues.push(issue)),
    { noProxy: '' },
  )
  assert.deepEqual(malformedIssues, [{ variable: 'all_proxy', reason: 'invalid_url' }])
})

test('invalid all_proxy falls back to explicit schemes and reports a diagnostic issue', () => {
  const issues: OutboundProxyIssue[] = []
  const policy = resolveOutboundProxy(
    {
      ALL_PROXY: 'socks5://127.0.0.1:7890',
      http_proxy: 'http://proxy.local:8080',
      https_proxy: 'http://proxy.local:8443',
    },
    (issue) => issues.push(issue),
  )
  assert.deepEqual(policy, { httpProxy: 'http://proxy.local:8080', httpsProxy: 'http://proxy.local:8443', noProxy: '' })
  assert.deepEqual(issues, [{ variable: 'ALL_PROXY', reason: 'unsupported_protocol' }])
})

test('uppercase variables, wildcard bypass and trailing-dot hosts are honored', () => {
  const policy = resolveOutboundProxy({ HTTP_PROXY: 'http://proxy.local:8080', NO_PROXY: 'example.com' })
  assert.equal(proxyForUrl(policy, new URL('http://example.com.')), undefined)
  const wildcard = resolveOutboundProxy({ http_proxy: 'http://proxy.local:8080', no_proxy: '*' })
  assert.equal(proxyForUrl(wildcard, new URL('http://public.test')), undefined)
})
