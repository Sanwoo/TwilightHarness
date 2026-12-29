import assert from 'node:assert/strict'
import { test } from 'node:test'
import { projectRemovalConfirmation } from '../src/kernel/policy/files.ts'
import { automationApiConfirmation, requiresAutomationApiConfirmation } from '../src/kernel/policy/execution.ts'
import { schedulePauseConfirmation } from '../src/kernel/policy/automation.ts'
import { escapedText, existingFileAccessLines, jsonText, modelSummaryRouteText } from '../src/kernel/policy/shared.ts'

test('escapedText escapes backslashes, line controls and all unsafe Unicode control/bidi ranges', () => {
  assert.equal(escapedText('safe 中文 / ok'), 'safe 中文 / ok')
  assert.equal(escapedText('line1\nline2\r\ttab'), 'line1\\nline2\\r\\ttab')
  assert.equal(escapedText('back\\slash'), 'back\\\\slash')
  const unsafe = [0x00, 0x01, 0x1f, 0x7f, 0x85, 0x9f, 0x061c, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]
  for (const code of unsafe) {
    const char = String.fromCodePoint(code)
    const escaped = escapedText(`a${char}b`)
    assert.equal(escaped, `a\\u${code.toString(16).padStart(4, '0')}b`, `code ${code}`)
    assert.ok(!escaped.includes(char))
  }
  assert.equal(escapedText('ok\u00a0nbsp'), 'ok\u00a0nbsp')
  assert.equal(escapedText('emoji 😀'), 'emoji 😀')
})

test('jsonText serializes structured values, preserves safe newlines for pretty output and escapes unsafe Unicode', () => {
  assert.equal(jsonText({ a: 1, b: ['x'] }, 2), JSON.stringify({ a: 1, b: ['x'] }, null, 2))
  const pretty = jsonText({ line: 'a\nb' }, 2)
  assert.ok(pretty.includes('\n'))
  assert.match(pretty, /"line": "a\\nb"/)
  assert.equal(jsonText('a\u2028b'), '"a\\u2028b"')
  assert.equal(jsonText('a\u2066b'), '"a\\u2066b"')
  assert.equal(jsonText(null), 'null')
  assert.equal(jsonText(42), '42')
  assert.equal(jsonText('a\u001fb'), '"a\\u001fb"')
})

test('existingFileAccessLines formats only present grants/files and escapes untrusted paths', () => {
  assert.deepEqual(existingFileAccessLines(), [])
  assert.deepEqual(existingFileAccessLines({ activeGrants: [], files: [] }), [])
  assert.deepEqual(existingFileAccessLines({ activeGrants: [], files: ['/tmp/a\nb'] }), ['将恢复可读的已有文件快照：/tmp/a\\nb'])
  assert.deepEqual(existingFileAccessLines({ activeGrants: ['/allowed/\u202e', '/other'], files: [] }), ['将恢复可读的已有授权目录：/allowed/\\u202e、/other'])
  assert.deepEqual(existingFileAccessLines({ activeGrants: ['/g'], files: ['/f'] }), ['将恢复可读的已有授权目录：/g', '将恢复可读的已有文件快照：/f'])
})

test('modelSummaryRouteText prints escaped route fields and explicit fallbacks', () => {
  assert.equal(modelSummaryRouteText({ provider: 'openai', model: 'gpt', baseURL: 'https://api.example/v1', api: 'openai-responses' }), 'openai/gpt · https://api.example/v1（openai-responses）')
  assert.equal(modelSummaryRouteText({ provider: 'p', model: 'm' }), 'p/m · （未配置端点）（未知协议）')
  const escaped = modelSummaryRouteText({ provider: 'p\nq', model: 'm\u202e', baseURL: 'u\tv', api: 'openai-responses' })
  assert.equal(escaped, 'p\\nq/m\\u202e · u\\tv（openai-responses）')
  assert.ok(!escaped.includes('\u202e'))
})

test('project removal confirmation escapes project identity/folder, shows exact counts and states irreversible data removal without touching disk files', () => {
  const request = projectRemovalConfirmation({
    project: { id: 'project-1', name: 'Demo\nProject' },
    folderPath: '/tmp/demo\u202e/project',
    sessionCount: 4,
    scheduleTaskCount: 2,
    eventTriggerCount: 3,
  })
  assert.equal(request.kind, 'project-removal')
  assert.equal(request.confirmLabel, '永久删除项目')
  assert.ok(request.message.includes(escapedText('Demo\nProject')))
  assert.ok(request.detail.includes(escapedText('/tmp/demo\u202e/project')))
  assert.ok(request.detail.includes(escapedText('Demo\nProject')))
  assert.ok(request.detail.includes('将删除 4 个会话、2 个定时日程、3 个事件触发器。'))
  assert.equal(request.detail.includes('\u202e'), false)
  for (const impact of [
    '所有会话',
    '子 Agent',
    '任务与排队输入',
    '后台 Job',
    'Workflow',
    '定时日程',
    '固定命令',
    '受监督脚本',
    'MCP 事件触发器',
    '运行历史',
    'artifacts',
    '草稿',
    '偏好',
    '不可逆',
    '项目目录磁盘上的文件不受影响',
    '请核对项目名称',
  ]) {
    assert.ok(request.detail.includes(impact), `missing impact: ${impact}`)
  }
  const withoutFolder = projectRemovalConfirmation({ project: { id: 'project-2', name: 'No Folder' }, sessionCount: 0, scheduleTaskCount: 1, eventTriggerCount: 0 })
  assert.equal(withoutFolder.detail.includes('文件夹（展示路径，不会删除）'), false)
  assert.ok(withoutFolder.detail.includes('将删除 0 个会话、1 个定时日程、0 个事件触发器。'))
})

test('automation API confirmations cover enable, port, rotate, disabled rotation states and sanitized authority boundaries', () => {
  const secretToken = 'super-secret-automation-token-value-2026'
  const disabled = {
    revision: 1,
    enabled: false,
    port: 4789,
    manageSchedules: false,
    running: false,
    boundPort: null,
    tokenConfigured: false,
    tokenHint: null,
    token: secretToken,
  }
  const enabled = {
    revision: 2,
    enabled: true,
    port: 4789,
    manageSchedules: false,
    running: true,
    boundPort: 4789,
    tokenConfigured: true,
    tokenHint: '••••alue',
    token: secretToken,
  }

  assert.equal(requiresAutomationApiConfirmation(disabled, { enabled: false, port: 4789, manageSchedules: false }, false), false)
  assert.equal(requiresAutomationApiConfirmation(disabled, { enabled: true, port: 4789, manageSchedules: false }, false), true)
  assert.equal(requiresAutomationApiConfirmation(disabled, { enabled: false, port: 4789, manageSchedules: false }, true), true)
  assert.equal(requiresAutomationApiConfirmation(enabled, { enabled: true, port: 4789, manageSchedules: false }, false), false)
  assert.equal(requiresAutomationApiConfirmation(enabled, { enabled: true, port: 4790, manageSchedules: false }, false), true)
  assert.equal(requiresAutomationApiConfirmation(enabled, { enabled: true, port: 4789, manageSchedules: false }, true), true)
  assert.equal(requiresAutomationApiConfirmation({ ...enabled, tokenConfigured: false }, { enabled: true, port: 4789, manageSchedules: false }, false), true)
  assert.equal(requiresAutomationApiConfirmation({ ...enabled, manageSchedules: false }, { enabled: true, port: 4789, manageSchedules: true }, false), true)
  assert.equal(requiresAutomationApiConfirmation({ ...enabled, manageSchedules: true }, { enabled: true, port: 4789, manageSchedules: false }, false), false)

  const enable = automationApiConfirmation({ previous: disabled, next: { enabled: true, port: 48790, manageSchedules: false }, rotateToken: false, protectedStorage: false })
  assert.equal(enable.kind, 'automation-api')
  assert.equal(enable.title, '修改本地自动化 HTTP API')
  assert.equal(enable.message, '允许启用本地自动化 HTTP API 吗？')
  assert.equal(enable.confirmLabel, '确认自动化 API 设置')
  assert.equal(enable.cancelLabel, '取消')
  for (const expected of [
    '启用状态：已停用 → 已启用',
    '监听端口：48790（仅绑定 IPv4 回环 127.0.0.1，不监听 0.0.0.0 或 ::）',
    'Authorization: Bearer token',
    'POST /v1/projects/<projectId>/schedules/<scheduleId>/run',
    '来源标记为 api',
    '不能创建、修改或删除日程、事件触发器或其他配置，也不能触发事件触发器',
    '轮换令牌：否',
    '拒绝带 Origin 头的浏览器请求，不提供 CORS 头',
    '系统受保护存储不可用',
    '不进入本地备份',
  ]) {
    assert.ok(enable.detail.includes(expected), `enable confirmation missing: ${expected}`)
  }
  assert.equal(JSON.stringify(enable).includes(secretToken), false)

  const disabledPortChange = automationApiConfirmation({ previous: disabled, next: { enabled: false, port: 48790, manageSchedules: false }, rotateToken: false, protectedStorage: false })
  assert.equal(disabledPortChange.kind, 'automation-api')
  assert.equal(disabledPortChange.title, '修改本地自动化 HTTP API')
  assert.equal(disabledPortChange.message, '允许更新本地自动化 HTTP API 吗？')
  assert.equal(disabledPortChange.confirmLabel, '确认自动化 API 设置')
  assert.ok(disabledPortChange.detail.includes('启用状态：已停用 → 已停用'))
  assert.ok(disabledPortChange.detail.includes('监听端口：48790'))
  assert.equal(JSON.stringify(disabledPortChange).includes(secretToken), false)

  const portChange = automationApiConfirmation({ previous: enabled, next: { enabled: true, port: 48790, manageSchedules: false }, rotateToken: false, protectedStorage: true })
  assert.equal(portChange.kind, 'automation-api')
  assert.equal(portChange.title, '修改本地自动化 HTTP API')
  assert.equal(portChange.message, '允许更新本地自动化 HTTP API 吗？')
  assert.equal(portChange.confirmLabel, '确认自动化 API 设置')
  assert.ok(portChange.detail.includes('监听端口：48790'))
  assert.ok(portChange.detail.includes('轮换令牌：否'))
  assert.ok(portChange.detail.includes('系统受保护存储可用：令牌加密后写入当前本机 Profile，明文令牌不落盘。'))
  assert.equal(JSON.stringify(portChange).includes(secretToken), false)

  const rotateEnabled = automationApiConfirmation({ previous: enabled, next: { enabled: true, port: 4789, manageSchedules: false }, rotateToken: true, protectedStorage: true })
  assert.equal(rotateEnabled.kind, 'automation-api')
  assert.equal(rotateEnabled.title, '修改本地自动化 HTTP API')
  assert.equal(rotateEnabled.message, '允许更新本地自动化 HTTP API 吗？')
  assert.equal(rotateEnabled.confirmLabel, '确认自动化 API 设置')
  assert.ok(rotateEnabled.detail.includes('轮换令牌：是（旧令牌立即失效）'))
  assert.equal(JSON.stringify(rotateEnabled).includes(secretToken), false)

  const disabledFromEnabled = automationApiConfirmation({ previous: enabled, next: { enabled: false, port: 4789, manageSchedules: false }, rotateToken: true, protectedStorage: false })
  assert.equal(disabledFromEnabled.title, '停用并轮换令牌')
  assert.equal(disabledFromEnabled.message, '允许停用本地自动化 HTTP API 并轮换令牌吗？')
  assert.equal(disabledFromEnabled.confirmLabel, '停用并轮换令牌')
  assert.ok(disabledFromEnabled.detail.includes('启用状态：已启用 → 已停用'))
  assert.ok(disabledFromEnabled.detail.includes('轮换令牌：是（旧令牌立即失效）'))
  assert.ok(disabledFromEnabled.detail.includes('轮换后服务状态：停用，不启动监听；旧令牌立即失效且不可恢复，新令牌仅在本次成功响应中一次性显示。'))
  assert.equal(JSON.stringify(disabledFromEnabled).includes(secretToken), false)

  const disabledWhileDisabled = automationApiConfirmation({
    previous: { ...disabled, tokenConfigured: true, tokenHint: '••••alue' },
    next: { enabled: false, port: 4789, manageSchedules: false },
    rotateToken: true,
    protectedStorage: false,
  })
  assert.equal(disabledWhileDisabled.title, '轮换令牌并保持停用')
  assert.equal(disabledWhileDisabled.message, '允许轮换本地自动化 HTTP API 令牌并保持停用吗？')
  assert.equal(disabledWhileDisabled.confirmLabel, '轮换令牌并保持停用')
  assert.ok(disabledWhileDisabled.detail.includes('启用状态：已停用 → 已停用'))
  assert.ok(disabledWhileDisabled.detail.includes('轮换令牌：是（旧令牌立即失效）'))
  assert.ok(disabledWhileDisabled.detail.includes('轮换后服务状态：保持停用，不启动监听；旧令牌立即失效且不可恢复，新令牌仅在本次成功响应中一次性显示。'))
  assert.equal(JSON.stringify(disabledWhileDisabled).includes(secretToken), false)
})

test('automation API manageSchedules confirmation explains scoped management and revocation boundary', () => {
  const previous = {
    revision: 1,
    enabled: true,
    port: 4789,
    manageSchedules: false,
    running: true,
    boundPort: 4789,
    tokenConfigured: true,
    tokenHint: '••••1234',
  }
  const request = automationApiConfirmation({
    previous,
    next: { enabled: true, port: 4789, manageSchedules: true },
    rotateToken: false,
    protectedStorage: false,
  })
  assert.equal(request.kind, 'automation-api')
  assert.ok(request.detail.includes('日程管理能力：已停用 → 已启用'))
  assert.ok(request.detail.includes('仅已有会话/新建会话目标的提示词日程'))
  assert.ok(request.detail.includes('固定命令/脚本日程'))
  assert.ok(request.detail.includes('日程管理开关关闭后立即撤销管理能力'))
  assert.equal(request.detail.includes('不能创建、修改或删除日程'), false)
  const revoke = automationApiConfirmation({
    previous: { ...previous, manageSchedules: true },
    next: { enabled: true, port: 4789, manageSchedules: false },
    rotateToken: false,
    protectedStorage: false,
  })
  assert.ok(revoke.detail.includes('日程管理能力：已启用 → 已停用'))
  assert.ok(revoke.detail.includes('不能创建、修改或删除日程'))
})

test('schedule pause confirmation documents paused semantics and escapes untrusted schedule text', () => {
  const request = schedulePauseConfirmation({
    project: { id: 'project-1', name: 'Demo\nProject' },
    record: { id: 'schedule-1', title: 'Pause\u202eTitle', prompt: 'Do\nwork', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
    target: { kind: 'session', sessionId: 'session-1' },
    policy: { maxRuns: 3 },
    conversationId: 'session-1',
  })
  assert.equal(request.kind, 'schedule-automation')
  assert.equal(request.title, '暂停周期日程')
  assert.equal(request.confirmLabel, '确认暂停日程')
  assert.ok(request.detail.includes('暂停后日程状态变为 inactive，下次计划时间不复位'))
  assert.ok(request.detail.includes('需要重新确认当前模型路由与权限'))
  assert.equal(request.detail.includes('\u202e'), false)
})
