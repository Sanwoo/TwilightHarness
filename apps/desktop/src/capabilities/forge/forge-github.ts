import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { Type, type Static } from 'typebox'
import type { ForgeRepository, ForgeReference, ForgeSnapshot, ForgeFailure, ForgeFile, ForgeMethod } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { ForgeRepositorySchema, ForgeReferenceSchema, ForgeShaSchema, forgeReferenceUrl, forgeReferenceKey } from '@workspace/shared/capabilities'
import { ForgeError, forgeFailure, ghFailure, type ForgeRunner } from './forge-cli.ts'

// Reject traversal, separators and control characters before constructing any remote content endpoint.
export const forgePath = (path: string): boolean =>
  path.length > 0 &&
  path.length <= 4096 &&
  ![...path].some((character) => character === '\\' || character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) &&
  !path.split('/').some((part) => !part || part === '.' || part === '..')
export const forgeRemote = (value: string): ForgeRepository | null => {
  const scp = /^(?:[^@/:]+@)?([a-z0-9.-]+):([^/]+)\/(.+)$/i.exec(value)
  try {
    const url = value.includes('://') ? new URL(value) : null
    if (url && !['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) return null
    const parts = (url ? url.pathname.replace(/^\//, '') : scp ? `${scp[2]}/${scp[3]}` : '')
      .replace(/\.git\/?$/, '')
      .replace(/\/$/, '')
      .split('/')
    const host = url ? (url.protocol === 'https:' || url.protocol === 'http:' ? url.host : url.hostname) : scp?.[1]
    if (!host || parts.length !== 2 || parts[1] === '.' || parts[1] === '..') return null
    return parseDto(ForgeRepositorySchema, { host: host.toLowerCase(), owner: parts[0], name: parts[1] })
  } catch {
    return null
  }
}
export const forgeReference = (value: string, repository: ForgeRepository | null): ForgeReference => {
  try {
    if (/^#?[1-9]\d*$/.test(value) && repository) return parseDto(ForgeReferenceSchema, { ...repository, number: Number(value.replace('#', '')) })
    const url = new URL(value)
    const match = /^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)(?:\/.*)?$/.exec(url.pathname)
    if (!match || url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid PR URL')
    return parseDto(ForgeReferenceSchema, { host: url.host.toLowerCase(), owner: match[1], name: match[2], number: Number(match[3]) })
  } catch {
    throw new ForgeError('unsupported', '请输入完整 HTTPS PR URL，或当前 GitHub 仓库的 PR 编号。')
  }
}

/** Enterprise authority is the host user's existing gh host configuration, never a URL supplied by Renderer. */
export const configuredForgeHosts = async (): Promise<Set<string>> => {
  const directory =
    process.env.GH_CONFIG_DIR ?? (process.platform === 'win32' ? join(process.env.APPDATA ?? homedir(), 'GitHub CLI') : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'gh'))
  const text = await readFile(join(directory, 'hosts.yml'), 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw new ForgeError('unavailable', '无法读取宿主 gh 主机配置。')
  })
  if (Buffer.byteLength(text) > 1048576) throw new ForgeError('too-large', 'gh 主机配置过大。')
  const value: unknown = parse(text, { maxAliasCount: 0 })
  return new Set(['github.com', ...Object.keys(value && typeof value === 'object' && !Array.isArray(value) ? value : {}).map((host) => host.toLowerCase())])
}
const checkHost = async (host: string): Promise<void> => {
  if (!(await configuredForgeHosts()).has(host)) throw new ForgeError('host-unconfigured', '企业主机未在宿主 gh 中配置，未发起访问。')
}
const CheckSchema = Type.Union([
  Type.Object({ __typename: Type.Literal('CheckRun'), name: Type.String(), status: Type.String(), conclusion: Type.Union([Type.String(), Type.Null()]) }),
  Type.Object({ __typename: Type.Literal('StatusContext'), context: Type.String(), state: Type.String() }),
])
const connection = <T extends import('typebox').TSchema>(schema: T) => Type.Object({ nodes: Type.Array(schema, { maxItems: 100 }), pageInfo: Type.Object({ hasNextPage: Type.Boolean() }) })
const PullSchema = Type.Object({
  title: Type.String(),
  body: Type.String(),
  state: Type.Enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: Type.Boolean(),
  headRefOid: ForgeShaSchema,
  baseRefOid: ForgeShaSchema,
  headRefName: Type.String(),
  baseRefName: Type.String(),
  headRepository: Type.Union([Type.Object({ name: Type.String(), owner: Type.Object({ login: Type.String() }) }), Type.Null()]),
  additions: Type.Integer({ minimum: 0 }),
  deletions: Type.Integer({ minimum: 0 }),
  changedFiles: Type.Integer({ minimum: 0 }),
  reviewDecision: Type.Union([Type.String(), Type.Null()]),
  mergeable: Type.String(),
  mergeStateStatus: Type.String(),
  viewerCanUpdate: Type.Boolean(),
  commits: Type.Object({
    nodes: Type.Array(Type.Object({ commit: Type.Object({ statusCheckRollup: Type.Union([Type.Object({ contexts: connection(CheckSchema) }), Type.Null()]) }) }), { maxItems: 1 }),
  }),
  reviewThreads: connection(Type.Object({ isResolved: Type.Boolean() })),
})
const RepositorySchema = Type.Object({
  viewerPermission: Type.Union([Type.String(), Type.Null()]),
  squashMergeAllowed: Type.Boolean(),
  mergeCommitAllowed: Type.Boolean(),
  rebaseMergeAllowed: Type.Boolean(),
  pullRequest: PullSchema,
})
const EnvelopeSchema = Type.Object({
  data: Type.Optional(Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()])),
  errors: Type.Optional(Type.Array(Type.Object({ type: Type.Optional(Type.String()), message: Type.String(), path: Type.Optional(Type.Array(Type.Union([Type.String(), Type.Integer()]))) }))),
})
const fields = `viewerPermission squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed pullRequest(number:NUMBER) { title body state isDraft headRefOid baseRefOid headRefName baseRefName headRepository { name owner { login } } additions deletions changedFiles reviewDecision mergeable mergeStateStatus viewerCanUpdate commits(last:1) { nodes { commit { statusCheckRollup { contexts(first:100) { nodes { __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } } pageInfo { hasNextPage } } } } } } reviewThreads(first:100) { nodes { isResolved } pageInfo { hasNextPage } } }`
const FileSchema = Type.Object({
  filename: Type.String(),
  previous_filename: Type.Optional(Type.String()),
  status: Type.String(),
  additions: Type.Integer({ minimum: 0 }),
  deletions: Type.Integer({ minimum: 0 }),
  patch: Type.Optional(Type.String()),
})

export interface GitHubProvider {
  auth: (repository: ForgeRepository, cwd: string, signal: AbortSignal) => Promise<void>
  fetch: (refs: ForgeReference[], cwd: string, signal: AbortSignal) => Promise<Map<string, ForgeSnapshot | ForgeFailure>>
  inspect: (cwd: string, signal: AbortSignal) => Promise<{ repository: ForgeRepository; branch: string | null }>
  discover: (repository: ForgeRepository, branch: string | null, cwd: string, signal: AbortSignal) => Promise<ForgeReference[]>
  files: (ref: ForgeReference, cwd: string, signal: AbortSignal) => Promise<{ files: ForgeFile[]; limited: boolean }>
  file: (repository: ForgeRepository, commit: string, path: string, cwd: string, signal: AbortSignal) => Promise<string>
  act: (ref: ForgeReference, action: 'ready' | 'merge', headSha: string, method: ForgeMethod | undefined, cwd: string, signal: AbortSignal, guard: () => void) => Promise<void>
}

export const createGitHubProvider = (run: ForgeRunner): GitHubProvider => {
  const api = async (ref: ForgeRepository, args: string[], cwd: string, signal: AbortSignal, guard?: () => void): Promise<Awaited<ReturnType<ForgeRunner>>> => {
    await checkHost(ref.host)
    const output = await run('gh', args, cwd, signal, guard)
    return output
  }
  const auth = async (repository: ForgeRepository, cwd: string, signal: AbortSignal): Promise<void> => {
    const output = await api(repository, ['auth', 'status', '--hostname', repository.host], cwd, signal)
    if (output.code) throw new ForgeError('unauthenticated', 'gh 未登录此主机或登录已失效，请在宿主终端检查。')
  }
  const fetch = async (refs: ForgeReference[], cwd: string, signal: AbortSignal): Promise<Map<string, ForgeSnapshot | ForgeFailure>> => {
    const results = new Map<string, ForgeSnapshot | ForgeFailure>()
    const groups = new Map<string, ForgeReference[]>()
    refs.forEach((ref) => groups.set(ref.host, [...(groups.get(ref.host) ?? []), ref]))
    await Promise.all(
      [...groups].map(async ([host, group]): Promise<void> => {
        try {
          await auth(group[0]!, cwd, signal)
          const query = `{ ${group.map((ref, i) => `r${i}: repository(owner:${JSON.stringify(ref.owner)},name:${JSON.stringify(ref.name)}) { ${fields.replace('NUMBER', String(ref.number))} }`).join(' ')} }`
          const output = await api(group[0]!, ['api', 'graphql', '--hostname', host, '-f', `query=${query}`], cwd, signal)
          let envelope: Static<typeof EnvelopeSchema>
          try {
            envelope = parseDto(EnvelopeSchema, JSON.parse(output.stdout.toString('utf8')))
            if (!envelope.data && !envelope.errors?.length) throw ghFailure(output)
          } catch {
            throw ghFailure(output)
          }
          group.forEach((ref, i) => {
            const key = forgeReferenceKey(ref)
            const errors = envelope.errors?.filter((error) => !error.path?.length || error.path[0] === `r${i}`)
            if (errors?.length) {
              results.set(key, ghFailure({ stdout: Buffer.from(JSON.stringify(errors)), stderr: '' }).failure)
              return
            }
            try {
              const repository = parseDto(RepositorySchema, envelope.data?.[`r${i}`])
              const pr = repository.pullRequest
              const contexts = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts
              const methods: ForgeMethod[] = [
                ...(repository.squashMergeAllowed ? ['squash' as const] : []),
                ...(repository.mergeCommitAllowed ? ['merge' as const] : []),
                ...(repository.rebaseMergeAllowed ? ['rebase' as const] : []),
              ]
              results.set(key, {
                title: pr.title.slice(0, 2000),
                body: pr.body.slice(0, 16000),
                state: pr.state,
                draft: pr.isDraft,
                url: forgeReferenceUrl(ref),
                headSha: pr.headRefOid,
                baseSha: pr.baseRefOid,
                headRepository: pr.headRepository ? parseDto(ForgeRepositorySchema, { host, owner: pr.headRepository.owner.login, name: pr.headRepository.name }) : null,
                headBranch: pr.headRefName,
                baseBranch: pr.baseRefName,
                additions: pr.additions,
                deletions: pr.deletions,
                changedFiles: pr.changedFiles,
                reviewDecision: pr.reviewDecision ?? 'NONE',
                mergeability: pr.mergeable,
                mergeState: pr.mergeStateStatus,
                canReady: pr.viewerCanUpdate,
                mergeReady:
                  pr.state === 'OPEN' && !pr.isDraft && ['CLEAN', 'HAS_HOOKS', 'UNSTABLE'].includes(pr.mergeStateStatus) && ['WRITE', 'MAINTAIN', 'ADMIN'].includes(repository.viewerPermission ?? ''),
                methods,
                checks:
                  contexts?.nodes.map((check) => ({
                    name: (check.__typename === 'CheckRun' ? check.name : check.context).slice(0, 1000),
                    status: check.__typename === 'CheckRun' ? (check.status === 'COMPLETED' ? (check.conclusion ?? 'UNKNOWN') : check.status) : check.state,
                  })) ?? [],
                checksTruncated: contexts?.pageInfo.hasNextPage ?? false,
                unresolvedThreads: pr.reviewThreads.nodes.filter((thread) => !thread.isResolved).length,
                threadsTruncated: pr.reviewThreads.pageInfo.hasNextPage,
              })
            } catch {
              results.set(key, { code: 'unavailable', message: '此 PR 的 GitHub 状态缺失或格式不完整，请刷新。' })
            }
          })
        } catch (error: unknown) {
          group.forEach((ref) => results.set(forgeReferenceKey(ref), forgeFailure(error)))
        }
      }),
    )
    return results
  }
  return {
    auth,
    fetch,
    inspect: async (cwd: string, signal: AbortSignal): Promise<{ repository: ForgeRepository; branch: string | null }> => {
      const git = (args: string[]) => run('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], cwd, signal)
      const [inside, branchResult, configuration] = await Promise.all([
        git(['rev-parse', '--is-inside-work-tree']),
        git(['symbolic-ref', '--quiet', '--short', 'HEAD']),
        git(['config', '--local', '--get-regexp', '^(remote\\..*\\.url|branch\\..*\\.remote)$']),
      ])
      if (inside.code || inside.stdout.toString().trim() !== 'true') throw new ForgeError('unsupported', '当前目录不是普通 Git 工作目录。')
      const branch = branchResult.code === 0 ? branchResult.stdout.toString().trim() : null
      const entries = configuration.stdout.toString().trim().split('\n')
      const preferred = entries.find((line) => line.startsWith(`branch.${branch}.remote `))?.slice(`branch.${branch}.remote `.length) ?? 'origin'
      const rows = entries.flatMap((line) => {
        const match = /^remote\.(.+)\.url (.+)$/.exec(line)
        return match ? [{ name: match[1], repository: forgeRemote(match[2]!) }] : []
      })
      const selected = rows.find((row) => row.name === preferred) ?? rows.find((row) => row.name === 'origin') ?? rows[0]
      if (!selected?.repository) throw new ForgeError('unsupported', '当前 Git remote 不受 GitHub Forge 支持。')
      await checkHost(selected.repository.host)
      return { repository: selected.repository, branch }
    },
    discover: async (repository: ForgeRepository, branch: string | null, cwd: string, signal: AbortSignal): Promise<ForgeReference[]> => {
      await auth(repository, cwd, signal)
      if (!branch) return []
      const query = `query($owner:String!,$name:String!,$branch:String!){repository(owner:$owner,name:$name){defaultBranchRef{name} pullRequests(first:20,states:OPEN,headRefName:$branch,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number isCrossRepository headRefName}}}}`
      const output = await api(
        repository,
        ['api', 'graphql', '--hostname', repository.host, '-f', `query=${query}`, '-f', `owner=${repository.owner}`, '-f', `name=${repository.name}`, '-f', `branch=${branch}`],
        cwd,
        signal,
      )
      if (output.code) throw ghFailure(output)
      const schema = Type.Object({
        data: Type.Object({
          repository: Type.Object({
            defaultBranchRef: Type.Union([Type.Object({ name: Type.String() }), Type.Null()]),
            pullRequests: Type.Object({ nodes: Type.Array(Type.Object({ number: Type.Integer(), isCrossRepository: Type.Boolean(), headRefName: Type.String() }), { maxItems: 20 }) }),
          }),
        }),
      })
      const body = parseDto(schema, JSON.parse(output.stdout.toString('utf8'))).data.repository
      return body.defaultBranchRef?.name === branch
        ? []
        : body.pullRequests.nodes.filter((pr) => !pr.isCrossRepository && pr.headRefName === branch).map((pr) => parseDto(ForgeReferenceSchema, { ...repository, number: pr.number }))
    },
    files: async (ref: ForgeReference, cwd: string, signal: AbortSignal): Promise<{ files: ForgeFile[]; limited: boolean }> => {
      const files: ForgeFile[] = []
      for (const page of [1, 2, 3]) {
        const output = await api(ref, ['api', '--hostname', ref.host, '--method', 'GET', `repos/${ref.owner}/${ref.name}/pulls/${ref.number}/files?per_page=100&page=${page}`], cwd, signal)
        if (output.code) throw ghFailure(output)
        const rows = parseDto(Type.Array(FileSchema, { maxItems: 100 }), JSON.parse(output.stdout.toString('utf8')))
        files.push(
          ...rows.map((file): ForgeFile => {
            if (!forgePath(file.filename) || (file.previous_filename && !forgePath(file.previous_filename))) throw new ForgeError('unsupported', 'GitHub 返回了不安全的文件路径。')
            const patch = file.patch ?? null
            const changed = patch?.split('\n').filter((line) => (line.startsWith('+') && !line.startsWith('+++')) || (line.startsWith('-') && !line.startsWith('---'))).length ?? 0
            return {
              path: file.filename,
              previousPath: file.previous_filename ?? null,
              status: file.status,
              additions: file.additions,
              deletions: file.deletions,
              patch,
              patchLimited: patch === null || changed < file.additions + file.deletions,
            }
          }),
        )
        if (rows.length < 100) return { files, limited: false }
      }
      return { files, limited: true }
    },
    file: async (repository: ForgeRepository, commit: string, path: string, cwd: string, signal: AbortSignal): Promise<string> => {
      const output = await api(
        repository,
        [
          'api',
          '--hostname',
          repository.host,
          '--method',
          'GET',
          '-H',
          'Accept: application/vnd.github.raw+json',
          `repos/${repository.owner}/${repository.name}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${commit}`,
        ],
        cwd,
        signal,
      )
      if (output.code) throw ghFailure(output)
      try {
        if (output.stdout.includes(0)) throw new Error('Binary')
        return new TextDecoder('utf-8', { fatal: true }).decode(output.stdout)
      } catch {
        throw new ForgeError('binary', '此文件为二进制或非 UTF-8 内容，无法显示文本。')
      }
    },
    act: async (ref: ForgeReference, action: 'ready' | 'merge', headSha: string, method: ForgeMethod | undefined, cwd: string, signal: AbortSignal, guard: () => void): Promise<void> => {
      const args =
        action === 'ready'
          ? ['pr', 'ready', String(ref.number), '--repo', `${ref.host}/${ref.owner}/${ref.name}`]
          : ['api', '--hostname', ref.host, '--method', 'PUT', `repos/${ref.owner}/${ref.name}/pulls/${ref.number}/merge`, '-f', `merge_method=${method}`, '-f', `sha=${headSha}`]
      const output = await api(ref, args, cwd, signal, guard)
      if (output.code) throw ghFailure(output)
      if (action === 'merge' && !parseDto(Type.Object({ merged: Type.Boolean() }), JSON.parse(output.stdout.toString('utf8'))).merged)
        throw new ForgeError('unavailable', 'GitHub 未确认合并成功，请检查刷新后的 PR。')
    },
  }
}
