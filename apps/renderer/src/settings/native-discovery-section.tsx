/**
 * Module: renderer/settings/native-discovery-section
 * Responsibility: native application selector, discovery actions and discovered app list.
 * Boundary: presentational discovery controls driven by native settings state callbacks.
 */
import type { ReactElement } from 'react'
import type { NativeApps, NativeSelection } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { desktopClient } from '../app/clients/settings.ts'

export type RunNativeOperation = (operation: () => Promise<void>) => void

/** Discovered native applications that can populate the selector. */
const NativeDiscoveredApps = ({ apps, busy, setSelector }: { apps: NativeApps; busy: boolean; setSelector: (selector: string) => void }): ReactElement | null =>
  apps.length ? (
    <div className="settings-list">
      {apps.map((app) => (
        <button
          key={`${app.id}/${app.pid ?? app.path}`}
          type="button"
          className="settings-list-row settings-compact-row"
          disabled={busy}
          onClick={() => setSelector(app.path ?? String(app.pid ?? app.id))}
        >
          <span className="settings-row-copy">
            <span className="settings-row-name">
              {app.displayName} · {app.isRunning ? '运行中' : '已安装'}
            </span>
          </span>
        </button>
      ))}
    </div>
  ) : null

const NativeDiscoveryActions = ({
  selector,
  ready,
  busy,
  run,
  setApps,
  setSelection,
}: {
  selector: string
  ready: boolean
  busy: boolean
  run: RunNativeOperation
  setApps: (apps: NativeApps) => void
  setSelection: (selection: NativeSelection | null) => void
}): ReactElement => (
  <div className="settings-form-actions">
    <Button
      type="button"
      disabled={!ready || busy || !selector.trim()}
      onClick={() =>
        void run(async () => {
          setSelection(await desktopClient.inspectNativeApp({ selector: selector.trim() }))
        })
      }
    >
      核对身份
    </Button>
    <Button
      type="button"
      variant="ghost"
      className="settings-quiet-action"
      disabled={!ready || busy}
      onClick={() =>
        void run(async () => {
          setApps(await desktopClient.discoverNativeApps({}))
        })
      }
    >
      运行中的应用
    </Button>
    <Button
      type="button"
      variant="ghost"
      className="settings-quiet-action"
      disabled={!ready || busy || !selector.trim()}
      onClick={() =>
        void run(async () => {
          setApps(await desktopClient.discoverNativeApps({ query: selector.trim() }))
        })
      }
    >
      搜索已安装应用
    </Button>
  </div>
)

/** Application selector, discovery controls and discovered application list for native app inspection. */
export const NativeDiscoverySection = ({
  selectorId,
  selector,
  apps,
  ready,
  busy,
  run,
  setSelector,
  setApps,
  setSelection,
}: {
  selectorId: string
  selector: string
  apps: NativeApps
  ready: boolean
  busy: boolean
  run: RunNativeOperation
  setSelector: (selector: string) => void
  setApps: (apps: NativeApps) => void
  setSelection: (selection: NativeSelection | null) => void
}): ReactElement => (
  <section aria-label="检查应用身份" className="settings-section">
    <h3 className="settings-section-title">检查应用身份</h3>
    <div className="settings-fields">
      <Field className="settings-field">
        <FieldLabel htmlFor={selectorId}>应用名称、Bundle ID 或绝对路径</FieldLabel>
        <Input id={selectorId} value={selector} disabled={busy} onChange={(event) => setSelector(event.target.value)} placeholder="例如 com.example.NativeSample" />
      </Field>
    </div>
    <NativeDiscoveryActions selector={selector} ready={ready} busy={busy} run={run} setApps={setApps} setSelection={setSelection} />
    <NativeDiscoveredApps apps={apps} busy={busy} setSelector={setSelector} />
  </section>
)
