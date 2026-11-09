import { useSetting } from '../settings/use-setting.ts'
import { useId, useState, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldLabel, FieldDescription } from '@workspace/ui/components/field'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'

export const BrowserSettings = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const id = useId()
  const [setting, setSetting] = useState<{ revision: number; value: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const reading = useSetting(bridge, 'browser', setSetting, '浏览器设置读取失败。')
  const save = async (value: boolean): Promise<void> => {
    if (!setting || saving) return
    setSaving(true)
    try {
      const current = await bridge.readSetting('browser')
      setSetting(await bridge.writeSetting('browser', current.revision, value))
      setMessage(value ? '已开启；还需在项目中授权浏览器和文件访问。' : '已关闭并清理本机浏览器。')
    } catch {
      setMessage('保存未确认，请刷新后重试。')
    } finally {
      setSaving(false)
    }
  }
  return (
    <section aria-label="浏览器设置" className="flex flex-col gap-3">
      <Field orientation="horizontal">
        <Checkbox
          id={id}
          checked={setting?.value ?? false}
          disabled={!setting || saving}
          onCheckedChange={(value): void => {
            void save(value === true)
          }}
        />
        <FieldLabel htmlFor={id}>开启浏览器操作</FieldLabel>
      </Field>
      <FieldDescription>每个会话使用独立 Chromium。登录和验证码由本机用户接管处理。</FieldDescription>
      {message || reading.error ? (
        <Alert>
          <AlertDescription>{message || reading.error}</AlertDescription>
        </Alert>
      ) : null}
      {!setting ? (
        <Button variant="outline" size="sm" onClick={reading.reload}>
          重新读取
        </Button>
      ) : null}
    </section>
  )
}
