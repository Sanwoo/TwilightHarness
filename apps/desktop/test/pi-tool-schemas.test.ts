import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile } from '@earendil-works/pi-schema'
import { webToolSchemas } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { workspaceToolSchemas } from '@workspace/shared/resources'
import { AskUserQuestionSchema, piToolSchemas, questionParameters, TimedAskUserQuestionSchema } from '@workspace/shared/tasks'

test('all tool schemas compile under pi-schema and representative arguments validate', (): void => {
  const groups = { piToolSchemas, workspaceToolSchemas, webToolSchemas }
  for (const [group, schemas] of Object.entries(groups)) {
    for (const [name, schema] of Object.entries(schemas)) {
      assert.doesNotThrow(() => compile(schema, { coerce: true }), `${group}.${name}`)
    }
  }

  const read = compile(workspaceToolSchemas.read, { coerce: true })
  assert.equal(read.check({ file_path: 'notes.txt' }), true)
  assert.equal(read.check({ file_path: 'notes.txt', offset: 0 }), false)
  assert.equal(read.errors({ file_path: 'notes.txt', offset: 0 }).length > 0, true)
})

test('ask_user_question tool schema matches runtime legacy parsing while explicit timed parameters keep timeout', (): void => {
  assert.equal(piToolSchemas.ask_user_question, AskUserQuestionSchema)
  const tool = compile(piToolSchemas.ask_user_question, { coerce: true })
  const valid = { questions: [{ id: 'q1', question: 'Choose' }] }
  const timed = { ...valid, timeout: 30 }
  assert.equal(tool.check(valid), true)
  assert.equal(tool.check(timed), false)
  assert.deepEqual(parseDto(piToolSchemas.ask_user_question, valid), valid)
  assert.throws(() => parseDto(AskUserQuestionSchema, timed))
  assert.throws(() => parseDto(piToolSchemas.ask_user_question, timed))

  const timedSchema = compile(questionParameters({ mode: 'timed', timeout: 60 }), { coerce: true })
  assert.equal(questionParameters({ mode: 'legacy' }), AskUserQuestionSchema)
  assert.equal(timedSchema.check(valid), true)
  assert.equal(timedSchema.check(timed), true)
  assert.equal(timedSchema.check({ ...valid, timeout: 0 }), false)
  assert.deepEqual(parseDto(TimedAskUserQuestionSchema, timed), timed)
})
