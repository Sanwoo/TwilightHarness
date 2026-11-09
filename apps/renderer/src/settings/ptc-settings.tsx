import { useSetting } from './use-setting.ts'
import { useState, type ReactElement } from 'react'
import { defaultPtcSettings, validatePtcSettings, isValidPtcSettings, PtcSettingsSchema, ptcMode, type PtcSettings } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldLabel, FieldDescription, FieldGroup } from '@workspace/ui/components/field'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem } from '@workspace/ui/components/select'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'

const limits = [
  { key: 'timeoutMs', label: '默认执行时限（毫秒）' },
  { key: 'maxTimeoutMs', label: '最大执行时限（毫秒）' },
  { key: 'maxOutputBytes', label: '输出上限（字节）' },
  { key: 'maxMessageBytes', label: '控制消息上限（字节）' },
  { key: 'maxPendingCalls', label: '待处理工具调用上限' },
  { key: 'maxOldGenerationSizeMb', label: 'Node 堆上限（MiB）' },
] as const
export const PtcSettingsPanel = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const [state, setState] = useState<{ revision: number; value: PtcSettings } | null>(null)
  const [config, setConfig] = useState(defaultPtcSettings)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const reading = useSetting(
    bridge,
    'ptc',
    (saved: { revision: number; value: PtcSettings }): void => {
      setState(saved)
      setConfig(saved.value)
    },
    'Node 程序设置读取失败。',
  )
  const save = async (): Promise<void> => {
    if (!state) return
    setSaving(true)
    setMessage('')
    try {
      validatePtcSettings(config)
      const saved = await bridge.writeSetting('ptc', state.revision, config)
      setState(saved)
      setConfig(saved.value)
      setMessage('已保存，原保留环境已清理。')
    } catch (error: unknown) {
      setMessage(`保存未确认，请重新读取设置。${error instanceof Error ? error.message : ''}`)
    } finally {
      setSaving(false)
    }
  }
  const valid = isValidPtcSettings(config)
  return (
    <section aria-label="Node 程序调用设置" className="space-y-4">
      <h3 className="font-medium">Node 程序调用</h3>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="ptc-mode">程序语法</FieldLabel>
          <Select
            value={config.executionMode}
            disabled={!state || saving}
            onValueChange={(mode): void => {
              if (mode === 'per-call' || mode === 'persistent-in-memory' || mode === 'vm-script')
                setConfig((current) => ({ ...current, executionMode: mode, scriptPersistence: mode === 'vm-script' && current.scriptPersistence }))
            }}
          >
            <SelectTrigger id="ptc-mode">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="per-call">async 函数体 · 每次独立</SelectItem>
                <SelectItem value="persistent-in-memory">REPL · 保留内存</SelectItem>
                <SelectItem value="vm-script">Script · 最后表达式</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          <FieldDescription>
            {config.executionMode === 'per-call' ? '支持顶层 await 和 return；结果需显式 return。' : '支持顶层 await，最后表达式作为结果；不支持顶层 return。'} 使用 await import() 导入模块。
          </FieldDescription>
        </Field>
        {config.executionMode === 'vm-script' ? (
          <Field orientation="horizontal">
            <Checkbox
              id="ptc-persistence"
              checked={config.scriptPersistence}
              disabled={!state || saving}
              onCheckedChange={(checked): void => setConfig((current) => ({ ...current, scriptPersistence: checked === true }))}
            />
            <FieldLabel htmlFor="ptc-persistence">保留 Script 变量</FieldLabel>
          </Field>
        ) : null}
        <p className="text-muted-foreground text-sm">
          {ptcMode(config).retainsState ? '变量仅属于当前代理；取消、重启、恢复或权限变化后清空。' : '每次调用使用全新环境。'} 程序、工具调用和结果保留在会话中。
        </p>
        <details>
          <summary className="cursor-pointer text-sm">执行限额</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {limits.map(({ key, label }) => (
              <Field key={key}>
                <FieldLabel htmlFor={`ptc-${key}`}>{label}</FieldLabel>
                <Input
                  id={`ptc-${key}`}
                  type="number"
                  min={PtcSettingsSchema.properties[key].minimum}
                  max={PtcSettingsSchema.properties[key].maximum}
                  step={1}
                  value={Number.isFinite(config[key]) ? config[key] : ''}
                  disabled={!state || saving}
                  onChange={(event): void => setConfig((current) => ({ ...current, [key]: event.target.value === '' ? NaN : Number(event.target.value) }))}
                />
              </Field>
            ))}
          </div>
          <p className="text-muted-foreground mt-2 text-xs">时限包含内层工具和审批等待。输出及消息受当前宿主管道上限约束；堆限额不包含原生分配和后代进程。进程清理由公共执行宿主管理。</p>
        </details>
        <Button
          disabled={!state || saving || !valid}
          onClick={(): void => {
            void save()
          }}
        >
          保存 Node 程序设置
        </Button>
        {message || reading.error ? <p role="status">{message || reading.error}</p> : null}
      </FieldGroup>
    </section>
  )
}
