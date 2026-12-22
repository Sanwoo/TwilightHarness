import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { useId, useState, type ReactElement } from 'react'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { useSetting } from './use-setting.ts'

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
    <section aria-label="浏览器设置" className="settings-section">
      <h3 className="settings-section-title">浏览器操作</h3>
      <div className="settings-item-row">
        <span className="settings-item-copy">
          <label className="settings-row-name" htmlFor={id}>
            开启浏览器操作
          </label>
          <span className="settings-item-desc">每个会话使用独立 Chromium。登录和验证码由本机用户接管处理。</span>
        </span>
        <Checkbox
          id={id}
          aria-label="开启浏览器操作"
          className="settings-switch"
          checked={setting?.value ?? false}
          disabled={!setting || saving}
          onCheckedChange={(value): void => {
            void save(value === true)
          }}
        />
      </div>
      {message || reading.error ? (
        <p role={reading.error && !message ? 'alert' : 'status'} className={reading.error && !message ? 'settings-status-line is-error' : 'settings-status-line'}>
          {message || reading.error}
        </p>
      ) : null}
      {!setting ? (
        <div className="settings-inline-actions">
          <Button type="button" variant="ghost" size="sm" className="settings-text-action" onClick={reading.reload}>
            重新读取
          </Button>
        </div>
      ) : null}
    </section>
  )
}
