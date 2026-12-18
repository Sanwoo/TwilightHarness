import assert from 'node:assert/strict'
import { test } from 'node:test'
import { proxyForUrl, resolveOutboundProxy } from '../src/platform/network/outbound-proxy.ts'

test('outbound proxy resolves schemes, no_proxy rules and loopback bypass', () => {
  const reports: string[] = []
  const policy = resolveOutboundProxy(
    {
      http_proxy: 'http://proxy.local:8080',
      https_proxy: 'socks5://unsupported:1080',
      all_proxy: 'http://all.local:3128',
      no_proxy: 'example.com, api.other.test:8443, .internal',
    },
    (message) => reports.push(message),
  )
  assert.deepEqual(policy, { httpProxy: 'http://proxy.local:8080', noProxy: 'example.com, api.other.test:8443, .internal' })
  assert.equal(reports.length, 1)
  assert.match(reports[0]!, /https_proxy/)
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
  const invalid = resolveOutboundProxy({ http_proxy: 'ftp://proxy:21' }, () => {})
  assert.deepEqual(invalid, { noProxy: '' })
  assert.equal(proxyForUrl(invalid, new URL('http://public.test')), undefined)
})

test('uppercase variables, wildcard bypass and trailing-dot hosts are honored', () => {
  const policy = resolveOutboundProxy({ HTTP_PROXY: 'http://proxy.local:8080', NO_PROXY: 'example.com' })
  assert.equal(proxyForUrl(policy, new URL('http://example.com.')), undefined)
  const wildcard = resolveOutboundProxy({ http_proxy: 'http://proxy.local:8080', no_proxy: '*' })
  assert.equal(proxyForUrl(wildcard, new URL('http://public.test')), undefined)
})
