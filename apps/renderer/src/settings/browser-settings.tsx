import { useId, useState, type ReactElement } from 'react'
import { toast } from 'sonner'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { settleAsync } from '../app/async-result.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { useSetting } from './use-setting.ts'
import { SettingsStatusLine, SettingsSwitchRow, SettingsTextButton } from './settings-feedback.tsx'

export const BrowserSettings = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const id = useId()
  const [setting, setSetting] = useState<{ revision: number; value: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const reading = useSetting(bridge, 'browser', setSetting, '浏览器设置读取失败')
  const save = async (value: boolean): Promise<void> => {
    if (!setting || saving) return
    setSaving(true)
    const outcome = await settleAsync(async () => {
      const current = await bridge.readSetting('browser')
      return bridge.writeSetting('browser', current.revision, value)
    })
    if (outcome.ok) {
      setSetting(outcome.value)
      toast.success(value ? '已开启；项目会话可使用浏览器。' : '已关闭并清理本机浏览器。', { id: 'browser-settings-save' })
    } else {
      toast.error(`浏览器设置未保存：${ipcErrorMessage(outcome.error, '请刷新后重试。')}`, { id: 'browser-settings-save' })
    }
    setSaving(false)
  }
  return (
    <section aria-label="浏览器设置" className="settings-section">
      <h3 className="settings-section-title">浏览器操作</h3>
      <SettingsSwitchRow
        id={id}
        label="开启浏览器操作"
        description="每个会话使用独立 Chromium。登录和验证码由本机用户接管处理。"
        descriptionId={`${id}-description`}
        checked={setting?.value ?? false}
        disabled={!setting || saving}
        onChange={(value): void => {
          void save(value)
        }}
      />
      {reading.error ? <SettingsStatusLine error>{reading.error}</SettingsStatusLine> : null}
      {!setting ? (
        <div className="settings-inline-actions">
          <SettingsTextButton onClick={reading.reload}>重新读取</SettingsTextButton>
        </div>
      ) : null}
    </section>
  )
}
