import assert from 'node:assert/strict'
import { test } from 'node:test'
import { directoryGrantConfirmation, projectFolderGrantConfirmation, projectRemovalConfirmation } from '../src/kernel/policy/files.ts'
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
  assert.deepEqual(existingFileAccessLines({ activeGrants: [], files: ['/tmp/a\nb'] }), ['恢复可读文件：a\\nb'])
  assert.deepEqual(existingFileAccessLines({ activeGrants: ['/allowed/\u202e', '/other'], files: [] }), ['恢复可读目录：\\u202e、other'])
  assert.deepEqual(existingFileAccessLines({ activeGrants: ['/g'], files: ['/f'] }), ['恢复可读目录：g', '恢复可读文件：f'])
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
  assert.ok(request.detail.includes('文件夹：project（保留）'))
  assert.ok(request.detail.includes(escapedText('Demo\nProject')))
  assert.ok(request.detail.includes('将删除 4 个会话、2 个定时日程、3 个事件触发器。'))
  assert.equal(request.detail.includes('\u202e'), false)
  for (const impact of ['任务输入', 'Job/Workflow', '运行记录', '项目文件引用', '偏好', '不可恢复', '磁盘上的文件夹不受影响']) {
    assert.ok(request.detail.includes(impact), `missing impact: ${impact}`)
  }
  const withoutFolder = projectRemovalConfirmation({ project: { id: 'project-2', name: 'No Folder' }, sessionCount: 0, scheduleTaskCount: 1, eventTriggerCount: 0 })
  assert.equal(withoutFolder.detail.includes('文件夹：'), false)
  assert.ok(withoutFolder.detail.includes('将删除 0 个会话、1 个定时日程、0 个事件触发器。'))
})

test('automation API confirmations cover enable, port, rotate, disabled rotation states and sanitized authority boundaries', () => {
  const secretToken = 'super-secret-automation-token-value-2026'
  const disabled = {
    revision: 1,
    enabled: false,
    port: 4789,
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
    running: true,
    boundPort: 4789,
    tokenConfigured: true,
    tokenHint: '••••alue',
    token: secretToken,
  }

  assert.equal(requiresAutomationApiConfirmation(disabled, { enabled: false, port: 4789 }, false), false)
  assert.equal(requiresAutomationApiConfirmation(disabled, { enabled: true, port: 4789 }, false), true)
  assert.equal(requiresAutomationApiConfirmation(disabled, { enabled: false, port: 4789 }, true), true)
  assert.equal(requiresAutomationApiConfirmation(enabled, { enabled: true, port: 4789 }, false), false)
  assert.equal(requiresAutomationApiConfirmation(enabled, { enabled: true, port: 4790 }, false), true)
  assert.equal(requiresAutomationApiConfirmation(enabled, { enabled: true, port: 4789 }, true), true)
  assert.equal(requiresAutomationApiConfirmation({ ...enabled, tokenConfigured: false }, { enabled: true, port: 4789 }, false), true)

  const enable = automationApiConfirmation({ previous: disabled, next: { enabled: true, port: 48790 }, rotateToken: false, protectedStorage: false })
  assert.equal(enable.kind, 'automation-api')
  assert.equal(enable.title, '修改本机触发接口')
  assert.equal(enable.message, '启用本机触发接口？')
  assert.equal(enable.confirmLabel, '确认本机触发接口设置')
  assert.equal(enable.cancelLabel, '取消')
  for (const expected of [
    '状态：已停用 → 已启用',
    '端口：48790（仅 127.0.0.1）',
    '轮换令牌：否',
    '仅运行已启用日程',
    'POST /v1/projects/<projectId>/schedules/<scheduleId>/run',
    '来源 api',
    '不可管理配置，不授予工具或审批',
    '拒绝带 Origin 的请求',
    '旧令牌轮换或停用后立即失效且不可恢复；新令牌仅显示一次',
    '受保护存储不可用',
    '不进入备份',
  ]) {
    assert.ok(enable.detail.includes(expected), `enable confirmation missing: ${expected}`)
  }
  assert.equal(enable.detail.includes('日程管理'), false)
  assert.equal(JSON.stringify(enable).includes(secretToken), false)

  const disabledPortChange = automationApiConfirmation({ previous: disabled, next: { enabled: false, port: 48790 }, rotateToken: false, protectedStorage: false })
  assert.equal(disabledPortChange.kind, 'automation-api')
  assert.equal(disabledPortChange.title, '修改本机触发接口')
  assert.equal(disabledPortChange.message, '更新本机触发接口？')
  assert.equal(disabledPortChange.confirmLabel, '确认本机触发接口设置')
  assert.ok(disabledPortChange.detail.includes('状态：已停用 → 已停用'))
  assert.ok(disabledPortChange.detail.includes('端口：48790'))
  assert.equal(JSON.stringify(disabledPortChange).includes(secretToken), false)

  const portChange = automationApiConfirmation({ previous: enabled, next: { enabled: true, port: 48790 }, rotateToken: false, protectedStorage: true })
  assert.equal(portChange.kind, 'automation-api')
  assert.equal(portChange.title, '修改本机触发接口')
  assert.equal(portChange.message, '更新本机触发接口？')
  assert.equal(portChange.confirmLabel, '确认本机触发接口设置')
  assert.ok(portChange.detail.includes('端口：48790'))
  assert.ok(portChange.detail.includes('轮换令牌：否'))
  assert.ok(portChange.detail.includes('令牌加密保存，不进入备份。'))
  assert.equal(JSON.stringify(portChange).includes(secretToken), false)

  const rotateEnabled = automationApiConfirmation({ previous: enabled, next: { enabled: true, port: 4789 }, rotateToken: true, protectedStorage: true })
  assert.equal(rotateEnabled.kind, 'automation-api')
  assert.equal(rotateEnabled.title, '修改本机触发接口')
  assert.equal(rotateEnabled.message, '更新本机触发接口？')
  assert.equal(rotateEnabled.confirmLabel, '确认本机触发接口设置')
  assert.ok(rotateEnabled.detail.includes('轮换令牌：是（旧令牌立即失效）'))
  assert.equal(JSON.stringify(rotateEnabled).includes(secretToken), false)

  const disabledFromEnabled = automationApiConfirmation({ previous: enabled, next: { enabled: false, port: 4789 }, rotateToken: true, protectedStorage: false })
  assert.equal(disabledFromEnabled.title, '停用并轮换令牌')
  assert.equal(disabledFromEnabled.message, '停用本机触发接口并轮换令牌？')
  assert.equal(disabledFromEnabled.confirmLabel, '停用并轮换令牌')
  assert.ok(disabledFromEnabled.detail.includes('状态：已启用 → 已停用'))
  assert.ok(disabledFromEnabled.detail.includes('轮换令牌：是（旧令牌立即失效）'))
  assert.ok(disabledFromEnabled.detail.includes('轮换后服务保持停用，不启动监听。'))
  assert.ok(disabledFromEnabled.detail.includes('旧令牌轮换或停用后立即失效且不可恢复；新令牌仅显示一次'))
  assert.equal(JSON.stringify(disabledFromEnabled).includes(secretToken), false)

  const disabledWhileDisabled = automationApiConfirmation({
    previous: { ...disabled, tokenConfigured: true, tokenHint: '••••alue' },
    next: { enabled: false, port: 4789 },
    rotateToken: true,
    protectedStorage: false,
  })
  assert.equal(disabledWhileDisabled.title, '轮换令牌并保持停用')
  assert.equal(disabledWhileDisabled.message, '轮换本机触发接口令牌并保持停用？')
  assert.equal(disabledWhileDisabled.confirmLabel, '轮换令牌并保持停用')
  assert.ok(disabledWhileDisabled.detail.includes('状态：已停用 → 已停用'))
  assert.ok(disabledWhileDisabled.detail.includes('轮换令牌：是（旧令牌立即失效）'))
  assert.ok(disabledWhileDisabled.detail.includes('轮换后服务保持停用，不启动监听。'))
  assert.ok(disabledWhileDisabled.detail.includes('新令牌仅显示一次'))
  assert.equal(JSON.stringify(disabledWhileDisabled).includes(secretToken), false)
})

test('folder confirmations show escaped names and user-facing consequences without internal architecture terms', () => {
  const folder = projectFolderGrantConfirmation('Demo\nProject', '/tmp/a\u202e/folder')
  assert.equal(folder.kind, 'directory-grant')
  assert.equal(folder.title, '打开并授权文件夹')
  assert.equal(folder.confirmLabel, '打开并授权')
  assert.equal(folder.cancelLabel, '取消')
  assert.ok(folder.message.includes(escapedText('Demo\nProject')))
  assert.ok(folder.detail.includes('文件夹：folder'))
  for (const expected of ['将创建项目并启用文件访问', '编辑或创建文件仍需按任务授权', '可在项目设置中撤销授权。']) {
    assert.ok(folder.detail.includes(expected), `folder confirmation missing: ${expected}`)
  }
  assert.equal(folder.detail.includes('\u202e'), false)
  assert.equal(JSON.stringify(folder).includes('Renderer'), false)

  const previous = { fileAccess: false }
  const grant = directoryGrantConfirmation({ id: 'project-1', name: 'Demo\nProject' }, previous, '/tmp/grant\u202e/dir')
  assert.equal(grant.kind, 'directory-grant')
  assert.equal(grant.title, '授权项目目录')
  assert.equal(grant.confirmLabel, '确认授权目录')
  assert.equal(grant.message, `为项目「${escapedText('Demo\nProject')}」授权访问所选目录？`)
  assert.ok(grant.detail.includes('目录：dir'))
  assert.ok(grant.detail.includes('新增目录授权'))
  assert.ok(grant.detail.includes('可在项目设置中撤销授权。'))
  assert.equal(grant.detail.includes('\u202e'), false)
  assert.equal(JSON.stringify(grant).includes('Renderer'), false)

  const reenable = directoryGrantConfirmation({ id: 'project-1', name: 'Demo\nProject' }, previous, '/tmp/project\u202e/root', { activeGrants: ['root'], files: ['secret.txt'] }, 'reenable')
  assert.equal(reenable.kind, 'directory-grant')
  assert.equal(reenable.title, '重新启用文件访问')
  assert.equal(reenable.confirmLabel, '重新启用文件访问')
  assert.equal(reenable.cancelLabel, '取消')
  assert.equal(reenable.message, `为项目「${escapedText('Demo\nProject')}」重新启用文件访问？`)
  assert.ok(reenable.detail.includes('目录：root'))
  assert.ok(reenable.detail.includes('恢复可读目录：root'))
  assert.ok(reenable.detail.includes('恢复可读文件：secret.txt'))
  assert.ok(reenable.detail.includes('编辑或创建文件仍需按任务授权'))
  assert.ok(reenable.detail.includes('可在项目设置中撤销授权。'))
  assert.equal(reenable.detail.includes('新增目录授权'), false)
  assert.equal(reenable.detail.includes('\u202e'), false)
  assert.equal(JSON.stringify(reenable).includes('Renderer'), false)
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
  assert.ok(request.detail.includes('暂停后不再自动运行；下次计划不复位，恢复需重新确认。'))
  assert.equal(request.detail.includes('\u202e'), false)
})
