import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseTextTarget, keyCombo, modifierArgs, normalizeScreenshot, projectSnapshot, secondaryActionCommand } from '../src/capabilities/native/agent-desktop-actions.ts'
import { appIdentity } from '../src/capabilities/native/agent-desktop-apps.ts'

test('agent-desktop snapshot projection indexes refs, bounds and truncation', (): void => {
  const projected = projectSnapshot(
    {
      snapshot_id: 's1',
      complete: true,
      tree: {
        role: 'window',
        name: 'Window',
        states: ['focused'],
        children: [
          { role: 'button', name: 'Save', ref_id: '@s1:e1', bounds: { x: 1, y: 2, width: 3, height: 4 }, available_actions: ['Press', 'SetValue'], states: ['enabled'] },
          { role: 'textfield', name: 'Name', ref_id: '@s1:e2', bounds: { x: 0, y: 0, width: 0, height: 0 }, available_actions: [], states: ['focused'] },
        ],
      },
    },
    { maxElements: 10, maxDepth: 5, details: true },
  )
  assert.equal(projected.snapshotId, 's1')
  assert.deepEqual(projected.refs, ['@s1:e1', '@s1:e2'])
  assert.equal(projected.elements.length, 2)
  assert.match(projected.tree, /Save/)
  assert.equal(projected.truncated, false)
  assert.equal(chooseTextTarget(projected.elements, projected.snapshotId, projected.refs), '@s1:e2')
  const limited = projectSnapshot(
    {
      snapshot_id: 's1',
      complete: true,
      tree: {
        role: 'window',
        children: [
          { role: 'a', ref_id: '@s1:e1' },
          { role: 'b', ref_id: '@s1:e2' },
        ],
      },
    },
    { maxElements: 1, maxDepth: 5, details: false },
  )
  assert.equal(limited.truncated, true)
})

test('agent-desktop action mapping, screenshot normalization and identity hashing stay stable', (): void => {
  assert.deepEqual(modifierArgs(['command', 'control', 'option', 'shift', 'fn']), ['--modifiers', 'cmd', '--modifiers', 'ctrl', '--modifiers', 'alt', '--modifiers', 'shift'])
  assert.equal(keyCombo('a', ['command', 'shift']), 'cmd+shift+a')
  assert.equal(keyCombo('plus', ['command']), 'cmd+plus')
  assert.equal(secondaryActionCommand('AXShowMenu'), 'right-click')
  const png = Buffer.alloc(24)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png)
  png.writeUInt32BE(10, 16)
  png.writeUInt32BE(20, 20)
  assert.deepEqual(normalizeScreenshot(png.toString('base64')), { data: png.toString('base64'), pixelWidth: 10, pixelHeight: 20 })
  assert.equal(appIdentity('App', 'com.example.app', '/Applications/App.app').id.length, 64)
  assert.equal(appIdentity('App', undefined, '/Applications/App.app').id.length, 64)
  assert.throws(() => appIdentity('App', undefined, undefined), /bundle identifier or an executable path/)
})

test('xa11y held click honors holdMs and releases buttons and modifiers on cancellation', async (): Promise<void> => {
  const { cancelActiveXa11yAction, clickWithHold } = await import('../src/capabilities/native/agent-desktop-xa11y.ts')
  const calls: string[] = []
  const simulator = {
    moveTo: async (point: [number, number]): Promise<void> => {
      calls.push(`move:${point.join(',')}`)
    },
    keyDown: async (key: string): Promise<void> => {
      calls.push(`down:${key}`)
    },
    keyUp: async (key: string): Promise<void> => {
      calls.push(`up:${key}`)
    },
    mouseDown: async (button?: 'left' | 'right' | 'middle'): Promise<void> => {
      calls.push(`mouseDown:${button}`)
    },
    mouseUp: async (button?: 'left' | 'right' | 'middle'): Promise<void> => {
      calls.push(`mouseUp:${button}`)
    },
    drag: async (): Promise<void> => {},
  }
  const waited: number[] = []
  await clickWithHold(
    [20, 30],
    { button: 'left', modifiers: ['command', 'shift'], holdMs: 500 },
    {
      simulator,
      wait: async (ms): Promise<void> => {
        waited.push(ms)
      },
    },
  )
  assert.deepEqual(waited, [500])
  assert.deepEqual(calls, ['move:20,30', 'down:Meta', 'down:Shift', 'mouseDown:left', 'mouseUp:left', 'up:Shift', 'up:Meta'])
  calls.length = 0
  const pending = clickWithHold(
    [40, 50],
    { button: 'right', modifiers: ['control'], holdMs: 1000 },
    {
      simulator,
      wait: (_ms, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Helper operation cancelled')), { once: true })
        }),
    },
  )
  for (let index = 0; index < 10 && !calls.includes('mouseDown:right'); index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  assert.ok(calls.includes('mouseDown:right'))
  await cancelActiveXa11yAction()
  await assert.rejects(pending, /cancelled/u)
  assert.deepEqual(calls, ['move:40,50', 'down:Ctrl', 'mouseDown:right', 'mouseUp:right', 'up:Ctrl'])
})
