/** Presentational fields for editing one MCP server configuration. */

import type { ReactElement } from 'react'
import type { McpServer, McpSettings } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { Textarea } from '@workspace/ui/components/textarea'

interface McpFormState {
  editing: string | null
  busy: boolean
  conflict: boolean
  saved: McpSettings | null
  config: McpServer
  args: string
  bindings: string
  secretRef: string
  secret: string
  memory: boolean
}

interface McpFormActions {
  setConfig: (config: McpServer) => void
  setArgs: (args: string) => void
  setBindings: (bindings: string) => void
  setSecretRef: (secretRef: string) => void
  setSecret: (secret: string) => void
  setMemory: (memory: boolean) => void
  onSubmit: () => void
  onRevoke: (secretRef: string) => void
}

const emptyServer = (): McpServer => ({ serverName: '', transport: 'stdio', command: '', args: [], env: {}, enabled: false })

/** Server name and transport selector. */
const McpIdentityFields = ({
  config,
  busy,
  setConfig,
  setBindings,
}: {
  config: McpServer
  busy: boolean
  setConfig: (config: McpServer) => void
  setBindings: (bindings: string) => void
}): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor="mcp-name">服务名称</FieldLabel>
      <Input id="mcp-name" required maxLength={80} value={config.serverName} disabled={busy} onChange={(event) => setConfig({ ...config, serverName: event.target.value })} />
    </Field>
    <Field>
      <FieldLabel htmlFor="mcp-transport">传输方式</FieldLabel>
      <Select
        value={config.transport}
        onValueChange={(value) => {
          setConfig(
            value === 'stdio'
              ? { ...emptyServer(), serverName: config.serverName, enabled: config.enabled }
              : { serverName: config.serverName, enabled: config.enabled, transport: 'streamable-http', url: '', headers: {} },
          )
          setBindings('{}')
        }}
      >
        <SelectTrigger id="mcp-transport">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="stdio">stdio</SelectItem>
            <SelectItem value="streamable-http">Streamable HTTP</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  </>
)

/** Stdio command, argument and working-directory fields. */
const McpStdioFields = ({
  config,
  args,
  busy,
  setConfig,
  setArgs,
}: {
  config: Extract<McpServer, { transport: 'stdio' }>
  args: string
  busy: boolean
  setConfig: (config: McpServer) => void
  setArgs: (args: string) => void
}): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor="mcp-command">启动命令</FieldLabel>
      <Input id="mcp-command" required value={config.command} disabled={busy} onChange={(event) => setConfig({ ...config, command: event.target.value })} />
    </Field>
    <Field>
      <FieldLabel htmlFor="mcp-args">启动参数（每行一个）</FieldLabel>
      <Textarea id="mcp-args" value={args} disabled={busy} onChange={(event) => setArgs(event.target.value)} />
    </Field>
    <Field>
      <FieldLabel htmlFor="mcp-cwd">工作目录</FieldLabel>
      <Input
        id="mcp-cwd"
        value={config.cwd ?? ''}
        placeholder="默认使用本机用户目录"
        disabled={busy}
        onChange={(event) => {
          const next = { ...config }
          if (event.target.value) next.cwd = event.target.value
          else delete next.cwd
          setConfig(next)
        }}
      />
    </Field>
  </>
)

/** Streamable HTTP endpoint field. */
const McpHttpFields = ({ config, busy, setConfig }: { config: Extract<McpServer, { transport: 'streamable-http' }>; busy: boolean; setConfig: (config: McpServer) => void }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="mcp-url">服务 URL</FieldLabel>
    <Input id="mcp-url" type="url" required value={config.url} disabled={busy} onChange={(event) => setConfig({ ...config, url: event.target.value })} />
  </Field>
)

/** Env/header binding JSON editor for the selected transport. */
const McpBindingsField = ({ config, bindings, busy, setBindings }: { config: McpServer; bindings: string; busy: boolean; setBindings: (bindings: string) => void }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="mcp-bindings">{config.transport === 'stdio' ? 'Env' : 'Headers'}（JSON）</FieldLabel>
    <Textarea id="mcp-bindings" value={bindings} disabled={busy} className="font-mono text-xs" onChange={(event) => setBindings(event.target.value)} />
    <FieldDescription>{'值使用 {"value":"普通值"} 或 {"secretRef":"引用名称"}；凭据必须使用引用。'}</FieldDescription>
  </Field>
)

/** Secret reference and value inputs plus stored-reference summary. */
const McpSecretFields = ({
  saved,
  busy,
  secretRef,
  secret,
  setSecretRef,
  setSecret,
}: {
  saved: McpSettings | null
  busy: boolean
  secretRef: string
  secret: string
  setSecretRef: (secretRef: string) => void
  setSecret: (secret: string) => void
}): ReactElement => (
  <>
    <FieldGroup className="grid gap-x-4 gap-y-6 @min-[480px]/settings-panel:grid-cols-2">
      <Field>
        <FieldLabel htmlFor="mcp-secret-ref">秘密引用名称</FieldLabel>
        <Input id="mcp-secret-ref" value={secretRef} disabled={busy} onChange={(event) => setSecretRef(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="mcp-secret">秘密值</FieldLabel>
        <Input id="mcp-secret" type="password" autoComplete="off" value={secret} disabled={busy} onChange={(event) => setSecret(event.target.value)} />
      </Field>
    </FieldGroup>
    <p className="text-muted-foreground text-xs">已保存引用：{saved?.secretRefs.join('、') || '无'}。留空保留；秘密值不会回传到界面。</p>
  </>
)

/** Session-only credential option and revoke action for a stored secret reference. */
const McpCredentialOptions = ({
  saved,
  busy,
  secretRef,
  memory,
  setMemory,
  onRevoke,
}: {
  saved: McpSettings | null
  busy: boolean
  secretRef: string
  memory: boolean
  setMemory: (memory: boolean) => void
  onRevoke: (secretRef: string) => void
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-3">
    <Checkbox id="mcp-memory" checked={memory || !saved?.protectedStorage} disabled={!saved?.protectedStorage || busy} onCheckedChange={(checked) => setMemory(checked === true)} />
    <label htmlFor="mcp-memory" className="text-sm">
      新凭据仅本次会话使用
    </label>
    <Button type="button" variant="outline" disabled={busy || !saved?.secretRefs.includes(secretRef)} onClick={() => onRevoke(secretRef)}>
      撤销所选秘密
    </Button>
  </div>
)

/** Enable-after-save checkbox row. */
const McpEnabledOption = ({ config, busy, setConfig }: { config: McpServer; busy: boolean; setConfig: (config: McpServer) => void }): ReactElement => (
  <div className="flex items-center gap-3">
    <Checkbox id="mcp-enabled" checked={config.enabled} disabled={busy} onCheckedChange={(checked) => setConfig({ ...config, enabled: checked === true })} />
    <label htmlFor="mcp-enabled" className="text-sm">
      保存后启用服务
    </label>
  </div>
)

/** Controlled MCP server form preserving draft inputs and confirmed save state. */
export const McpSettingsForm = ({ state, actions }: { state: McpFormState; actions: McpFormActions }): ReactElement => {
  const { editing, busy, conflict, saved, config, args, bindings, secretRef, secret, memory } = state
  const { setConfig, setArgs, setBindings, setSecretRef, setSecret, setMemory, onSubmit, onRevoke } = actions
  return (
    <form
      className="flex min-w-0 flex-col gap-6 border-t pt-6"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <h3 className="font-medium">{editing ? `编辑 ${editing}` : '新增服务'}</h3>
      <McpIdentityFields config={config} busy={busy} setConfig={setConfig} setBindings={setBindings} />
      {config.transport === 'stdio' ? (
        <McpStdioFields config={config} args={args} busy={busy} setConfig={setConfig} setArgs={setArgs} />
      ) : (
        <McpHttpFields config={config} busy={busy} setConfig={setConfig} />
      )}
      <McpBindingsField config={config} bindings={bindings} busy={busy} setBindings={setBindings} />
      <McpSecretFields saved={saved} busy={busy} secretRef={secretRef} secret={secret} setSecretRef={setSecretRef} setSecret={setSecret} />
      <McpCredentialOptions saved={saved} busy={busy} secretRef={secretRef} memory={memory} setMemory={setMemory} onRevoke={onRevoke} />
      <McpEnabledOption config={config} busy={busy} setConfig={setConfig} />
      <Button type="submit" disabled={busy || !saved || conflict}>
        {busy ? '正在保存并关闭旧连接…' : '保存服务'}
      </Button>
    </form>
  )
}
