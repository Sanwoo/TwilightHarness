import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isTestHarnessMarker, testHarnessChannels, testHarnessMarker, testHarnessMethods } from '@workspace/shared/shell'
import { taskMethods } from '@workspace/shared/tasks'

test('test harness contract stays narrow and reuses the product task DTOs', (): void => {
  assert.equal(testHarnessMarker, 'twilight-desktop-test-harness')
  assert.equal(isTestHarnessMarker(testHarnessMarker), true)
  assert.equal(isTestHarnessMarker('missing'), false)
  assert.equal(isTestHarnessMarker(undefined), false)
  assert.equal(testHarnessMethods.createFakeTask.channel, testHarnessChannels.createFakeTask)
  assert.equal(testHarnessMethods.createFakeTask.input, taskMethods.createLocalTask.input)
  assert.equal(testHarnessMethods.createFakeTask.output, taskMethods.createLocalTask.output)
  assert.deepEqual(Object.keys(testHarnessChannels), ['createFakeTask'])
  assert.deepEqual(Object.keys(testHarnessMethods), ['createFakeTask'])
})
