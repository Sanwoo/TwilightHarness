import { isIP } from 'node:net'
import type { Dispatcher } from 'undici'

export interface OutboundProxyPolicy {
  httpProxy?: string
  httpsProxy?: string
  noProxy: string
}
export interface OutboundProxyIssue {
  variable: string
  reason: 'invalid_url' | 'unsupported_protocol'
}
const proxyNames = ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY', 'no_proxy', 'NO_PROXY']
const launchEnvironment = Object.fromEntries(proxyNames.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]!]])))

/** Only trusted model Runtime processes receive the launch proxy credentials. */
export const outboundProxyEnvironment = (): Record<string, string> => ({ ...launchEnvironment })

export const resolveOutboundProxy = (environment: Readonly<Record<string, string | undefined>>, report: (issue: OutboundProxyIssue) => void = (): void => {}): OutboundProxyPolicy => {
  const read = (name: string): { name: string; value: string } | undefined =>
    [name, name.toUpperCase()].map((name) => ({ name, value: environment[name]?.trim() ?? '' })).find((entry) => entry.value !== '')
  // Rejected and absent are distinct: an explicitly unsupported scheme must stay direct.
  const proxy = (name: string): string | null | undefined => {
    const entry = read(name)
    if (!entry) return undefined
    const url = URL.parse(entry.value)
    if (!url) {
      report({ variable: entry.name, reason: 'invalid_url' })
      return null
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
      report({ variable: entry.name, reason: 'unsupported_protocol' })
      return null
    }
    return entry.value
  }
  const all = proxy('all_proxy') ?? undefined
  const http = proxy('http_proxy')
  const https = proxy('https_proxy')
  const httpProxy = http === null ? undefined : (http ?? all)
  const httpsProxy = https === null ? undefined : (https ?? all ?? httpProxy)
  return { ...(httpProxy ? { httpProxy } : {}), ...(httpsProxy ? { httpsProxy } : {}), noProxy: read('no_proxy')?.value ?? '' }
}

const loopbackHosts = new Set(['::1', '::', '0.0.0.0'])

/** Local and loopback destinations always bypass any configured outbound proxy. */
const isLoopbackHost = (host: string, mapped: string | undefined): boolean =>
  host === 'localhost' ||
  host.endsWith('.localhost') ||
  loopbackHosts.has(host) ||
  (isIP(host) === 4 && host.startsWith('127.')) ||
  (mapped !== undefined && Number.parseInt(mapped, 16) >>> 8 === 127) ||
  (host.startsWith('::ffff:') && isIP(host.slice(7)) === 4 && host.slice(7).startsWith('127.'))

export const proxyForUrl = (policy: OutboundProxyPolicy, url: URL): string | undefined => {
  const proxy = url.protocol === 'https:' ? policy.httpsProxy : url.protocol === 'http:' ? policy.httpProxy : undefined
  if (!proxy) return undefined
  const host = url.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase()
  const mapped = /^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(host)?.[1]
  if (isLoopbackHost(host, mapped)) return undefined
  const port = url.port || (url.protocol === 'https:' ? '443' : '80')
  const bypass = policy.noProxy.split(/[,\s]+/).some((entry) => {
    if (entry === '*') return true
    const match = /^(?:\[([^\]]+)\]|([^:]+))(?::(\d+))?$/.exec(entry.toLowerCase())
    const candidate = (match?.[1] ?? match?.[2] ?? entry.toLowerCase()).replace(/^\*?\./, '').replace(/\.$/, '')
    return candidate !== '' && (!match?.[3] || match[3] === port) && (host === candidate || host.endsWith(`.${candidate}`))
  })
  return bypass ? undefined : proxy
}

/** One matcher owns routing for Node fetch and undici fetch, including every redirect origin. */
export const installOutboundProxy = async (policy: OutboundProxyPolicy): Promise<() => Promise<void>> => {
  if (policy.httpProxy === undefined && policy.httpsProxy === undefined) return async (): Promise<void> => {}
  const { Agent, Pool, ProxyAgent, getGlobalDispatcher, setGlobalDispatcher } = await import('undici')
  const previous = getGlobalDispatcher()
  const agent = new Agent({
    factory: (origin, options): Dispatcher => {
      const proxy = proxyForUrl(policy, new URL(origin))
      return proxy ? new ProxyAgent({ ...options, uri: proxy }) : new Pool(origin, options)
    },
  })
  setGlobalDispatcher(agent)
  return async (): Promise<void> => {
    setGlobalDispatcher(previous)
    await agent.close()
  }
}
