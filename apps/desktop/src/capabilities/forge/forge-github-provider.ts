/**
 * GitHub CLI provider operations for Forge snapshots, discovery, files and explicit PR actions.
 * Every call is host-checked and bounded; GraphQL/REST responses are validated before projection.
 */
import {
  type ForgeRepository,
  type ForgeReference,
  type ForgeSnapshot,
  type ForgeFailure,
  type ForgeFile,
  type ForgeMethod,
  ForgeRepositorySchema,
  ForgeReferenceSchema,
  forgeReferenceKey,
  forgeReferenceUrl,
} from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { Type, type Static } from 'typebox'
import { ForgeError, forgeFailure, ghFailure, type ForgeRunner } from './forge-cli.ts'
import { checkHost, forgePath, forgeRemote } from './forge-github-identity.ts'
import { DiscoverResponseSchema, EnvelopeSchema, FileSchema, MergeResultSchema, RepositorySchema, pullRequestFields } from './forge-github-schemas.ts'

type ForgeRunResult = Awaited<ReturnType<ForgeRunner>>
type ProviderApi = (ref: ForgeRepository, args: string[], cwd: string, signal: AbortSignal, guard?: () => void) => Promise<ForgeRunResult>

/** Host CLI operations used by the Forge service. */
export interface GitHubProvider {
  auth: (repository: ForgeRepository, cwd: string, signal: AbortSignal) => Promise<void>
  fetch: (refs: ForgeReference[], cwd: string, signal: AbortSignal) => Promise<Map<string, ForgeSnapshot | ForgeFailure>>
  inspect: (cwd: string, signal: AbortSignal) => Promise<{ repository: ForgeRepository; branch: string | null }>
  discover: (repository: ForgeRepository, branch: string | null, cwd: string, signal: AbortSignal) => Promise<ForgeReference[]>
  files: (ref: ForgeReference, cwd: string, signal: AbortSignal) => Promise<{ files: ForgeFile[]; limited: boolean }>
  file: (repository: ForgeRepository, commit: string, path: string, cwd: string, signal: AbortSignal) => Promise<string>
  act: (ref: ForgeReference, action: 'ready' | 'merge', headSha: string, method: ForgeMethod | undefined, cwd: string, signal: AbortSignal, guard: () => void) => Promise<void>
}

const createApi =
  (run: ForgeRunner): ProviderApi =>
  async (ref, args, cwd, signal, guard) => {
    await checkHost(ref.host)
    return run('gh', args, cwd, signal, guard)
  }

const authenticate = async (api: ProviderApi, repository: ForgeRepository, cwd: string, signal: AbortSignal): Promise<void> => {
  const output = await api(repository, ['auth', 'status', '--hostname', repository.host], cwd, signal)
  if (output.code) throw new ForgeError('unauthenticated', 'gh 未登录此主机或登录已失效，请在宿主终端检查。')
}

const buildFetchQuery = (group: ForgeReference[]): string =>
  `{ ${group.map((ref, i) => `r${i}: repository(owner:${JSON.stringify(ref.owner)},name:${JSON.stringify(ref.name)}) { ${pullRequestFields.replace('NUMBER', String(ref.number))} }`).join(' ')} }`

const parseFetchEnvelope = (output: ForgeRunResult): Static<typeof EnvelopeSchema> => {
  try {
    const envelope = parseDto(EnvelopeSchema, JSON.parse(output.stdout.toString('utf8')))
    if (!envelope.data && !envelope.errors?.length) throw ghFailure(output)
    return envelope
  } catch {
    throw ghFailure(output)
  }
}

const buildSnapshot = (host: string, ref: ForgeReference, repository: Static<typeof RepositorySchema>): ForgeSnapshot => {
  const pr = repository.pullRequest
  const contexts = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts
  const methods: ForgeMethod[] = [
    ...(repository.squashMergeAllowed ? ['squash' as const] : []),
    ...(repository.mergeCommitAllowed ? ['merge' as const] : []),
    ...(repository.rebaseMergeAllowed ? ['rebase' as const] : []),
  ]
  return {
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
    mergeReady: pr.state === 'OPEN' && !pr.isDraft && ['CLEAN', 'HAS_HOOKS', 'UNSTABLE'].includes(pr.mergeStateStatus) && ['WRITE', 'MAINTAIN', 'ADMIN'].includes(repository.viewerPermission ?? ''),
    methods,
    checks:
      contexts?.nodes.map((check) => ({
        name: (check.__typename === 'CheckRun' ? check.name : check.context).slice(0, 1000),
        status: check.__typename === 'CheckRun' ? (check.status === 'COMPLETED' ? (check.conclusion ?? 'UNKNOWN') : check.status) : check.state,
      })) ?? [],
    checksTruncated: contexts?.pageInfo.hasNextPage ?? false,
    unresolvedThreads: pr.reviewThreads.nodes.filter((thread) => !thread.isResolved).length,
    threadsTruncated: pr.reviewThreads.pageInfo.hasNextPage,
  }
}

const applyRefEnvelope = (results: Map<string, ForgeSnapshot | ForgeFailure>, host: string, ref: ForgeReference, index: number, envelope: Static<typeof EnvelopeSchema>): void => {
  const key = forgeReferenceKey(ref)
  const errors = envelope.errors?.filter((error) => !error.path?.length || error.path[0] === `r${index}`)
  if (errors?.length) {
    results.set(key, ghFailure({ stdout: Buffer.from(JSON.stringify(errors)), stderr: '' }).failure)
    return
  }
  try {
    const repository = parseDto(RepositorySchema, envelope.data?.[`r${index}`])
    results.set(key, buildSnapshot(host, ref, repository))
  } catch {
    results.set(key, { code: 'unavailable', message: '此 PR 的 GitHub 状态缺失或格式不完整，请刷新。' })
  }
}

const applyGroupEnvelope = (results: Map<string, ForgeSnapshot | ForgeFailure>, host: string, group: ForgeReference[], envelope: Static<typeof EnvelopeSchema>): void => {
  group.forEach((ref, i) => applyRefEnvelope(results, host, ref, i, envelope))
}

const fetchHostGroup = async (api: ProviderApi, results: Map<string, ForgeSnapshot | ForgeFailure>, host: string, group: ForgeReference[], cwd: string, signal: AbortSignal): Promise<void> => {
  try {
    await authenticate(api, group[0]!, cwd, signal)
    const query = buildFetchQuery(group)
    const output = await api(group[0]!, ['api', 'graphql', '--hostname', host, '-f', `query=${query}`], cwd, signal)
    const envelope = parseFetchEnvelope(output)
    applyGroupEnvelope(results, host, group, envelope)
  } catch (error: unknown) {
    group.forEach((ref) => results.set(forgeReferenceKey(ref), forgeFailure(error)))
  }
}

const fetchSnapshots = async (api: ProviderApi, refs: ForgeReference[], cwd: string, signal: AbortSignal): Promise<Map<string, ForgeSnapshot | ForgeFailure>> => {
  const results = new Map<string, ForgeSnapshot | ForgeFailure>()
  const groups = new Map<string, ForgeReference[]>()
  refs.forEach((ref) => groups.set(ref.host, [...(groups.get(ref.host) ?? []), ref]))
  await Promise.all([...groups].map(async ([host, group]): Promise<void> => fetchHostGroup(api, results, host, group, cwd, signal)))
  return results
}

const inspectRepository = async (run: ForgeRunner, cwd: string, signal: AbortSignal): Promise<{ repository: ForgeRepository; branch: string | null }> => {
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
}

const discoverReferences = async (api: ProviderApi, repository: ForgeRepository, branch: string | null, cwd: string, signal: AbortSignal): Promise<ForgeReference[]> => {
  await authenticate(api, repository, cwd, signal)
  if (!branch) return []
  const query = `query($owner:String!,$name:String!,$branch:String!){repository(owner:$owner,name:$name){defaultBranchRef{name} pullRequests(first:20,states:OPEN,headRefName:$branch,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number isCrossRepository headRefName}}}}`
  const output = await api(
    repository,
    ['api', 'graphql', '--hostname', repository.host, '-f', `query=${query}`, '-f', `owner=${repository.owner}`, '-f', `name=${repository.name}`, '-f', `branch=${branch}`],
    cwd,
    signal,
  )
  if (output.code) throw ghFailure(output)
  const body = parseDto(DiscoverResponseSchema, JSON.parse(output.stdout.toString('utf8'))).data.repository
  return body.defaultBranchRef?.name === branch
    ? []
    : body.pullRequests.nodes.filter((pr) => !pr.isCrossRepository && pr.headRefName === branch).map((pr) => parseDto(ForgeReferenceSchema, { ...repository, number: pr.number }))
}

const toForgeFile = (file: Static<typeof FileSchema>): ForgeFile => {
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
}

const listPullFiles = async (api: ProviderApi, ref: ForgeReference, cwd: string, signal: AbortSignal): Promise<{ files: ForgeFile[]; limited: boolean }> => {
  const files: ForgeFile[] = []
  for (const page of [1, 2, 3]) {
    const output = await api(ref, ['api', '--hostname', ref.host, '--method', 'GET', `repos/${ref.owner}/${ref.name}/pulls/${ref.number}/files?per_page=100&page=${page}`], cwd, signal)
    if (output.code) throw ghFailure(output)
    const rows = parseDto(Type.Array(FileSchema, { maxItems: 100 }), JSON.parse(output.stdout.toString('utf8')))
    files.push(...rows.map(toForgeFile))
    if (rows.length < 100) return { files, limited: false }
  }
  return { files, limited: true }
}

const readPullFile = async (api: ProviderApi, repository: ForgeRepository, commit: string, path: string, cwd: string, signal: AbortSignal): Promise<string> => {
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
}

const actOnPull = async (
  api: ProviderApi,
  ref: ForgeReference,
  action: 'ready' | 'merge',
  headSha: string,
  method: ForgeMethod | undefined,
  cwd: string,
  signal: AbortSignal,
  guard: () => void,
): Promise<void> => {
  const args =
    action === 'ready'
      ? ['pr', 'ready', String(ref.number), '--repo', `${ref.host}/${ref.owner}/${ref.name}`]
      : ['api', '--hostname', ref.host, '--method', 'PUT', `repos/${ref.owner}/${ref.name}/pulls/${ref.number}/merge`, '-f', `merge_method=${method}`, '-f', `sha=${headSha}`]
  const output = await api(ref, args, cwd, signal, guard)
  if (output.code) throw ghFailure(output)
  if (action === 'merge' && !parseDto(MergeResultSchema, JSON.parse(output.stdout.toString('utf8'))).merged) throw new ForgeError('unavailable', 'GitHub 未确认合并成功，请检查刷新后的 PR。')
}

/** Create host-checked GitHub operations backed by the supplied Forge CLI runner. */
export const createGitHubProvider = (run: ForgeRunner): GitHubProvider => {
  const api = createApi(run)
  return {
    auth: (repository, cwd, signal) => authenticate(api, repository, cwd, signal),
    fetch: (refs, cwd, signal) => fetchSnapshots(api, refs, cwd, signal),
    inspect: (cwd, signal) => inspectRepository(run, cwd, signal),
    discover: (repository, branch, cwd, signal) => discoverReferences(api, repository, branch, cwd, signal),
    files: (ref, cwd, signal) => listPullFiles(api, ref, cwd, signal),
    file: (repository, commit, path, cwd, signal) => readPullFile(api, repository, commit, path, cwd, signal),
    act: (ref, action, headSha, method, cwd, signal, guard) => actOnPull(api, ref, action, headSha, method, cwd, signal, guard),
  }
}
