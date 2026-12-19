/**
 * Node REPL top-level-await transformation adapted for complete Script submissions.
 * Source: Node.js v26.6.0, lib/internal/repl/await.js:
 * https://github.com/nodejs/node/blob/v26.6.0/lib/internal/repl/await.js
 * Aligned with DSH f3803c9; incomplete input is a SyntaxError.
 * https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/evaluators/vm-script-await.ts
 */
/*! @license
 * Copyright Node.js contributors. All rights reserved.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to
 * deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
 * sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
 * IN THE SOFTWARE.
 */
import MagicString from 'magic-string'
import { type AnyNode, type BlockStatement, type ExpressionStatement, type Identifier } from 'acorn'

import { base, recursive, type RecursiveVisitors, type WalkerCallback } from 'acorn-walk'
import { boxVariableDeclaration, isTopLevelDeclaration, parseWrappedProgram, rewriteFinalStatement, type TransformState } from './ptc-script-await-transform.ts'

const noop = (): void => {}
const nativeVisitors = base as Required<RecursiveVisitors<TransformState>>
const visitorsWithoutAncestors: RecursiveVisitors<TransformState> = {
  ClassDeclaration(node, state, c) {
    // Anonymous declarations are invalid inside the parsed async body.
    const name = (node.id as Identifier).name
    if (isTopLevelDeclaration(state)) {
      state.prepend(node, `${name}=`)
      state.hoistedDeclarationStatements.push(`let ${name}; `)
    }

    nativeVisitors.ClassDeclaration(node, state, c)
  },
  ForOfStatement(node, state, c) {
    if (node.await) {
      state.containsAwait = true
    }
    nativeVisitors.ForOfStatement(node, state, c)
  },
  FunctionDeclaration(node, state) {
    // Anonymous declarations are invalid inside the parsed async body.
    const name = (node.id as Identifier).name
    state.prepend(node, `this.${name} = ${name}; `)
    state.hoistedDeclarationStatements.push(`var ${name}; `)
  },
  FunctionExpression: noop,
  ArrowFunctionExpression: noop,
  MethodDefinition(node, state, c) {
    // Computed keys execute while the class is defined; method bodies do not.
    if (node.computed) c(node.key, state)
  },
  StaticBlock: noop,
  AwaitExpression(node, state, c) {
    state.containsAwait = true
    nativeVisitors.AwaitExpression(node, state, c)
  },
  ReturnStatement(node, state, c) {
    state.containsReturn = true
    nativeVisitors.ReturnStatement(node, state, c)
  },
  VariableDeclaration(node, state, c) {
    boxVariableDeclaration(node, state, c)
  },
}

type Visitor = (node: AnyNode, state: TransformState, c: WalkerCallback<TransformState>) => void
const visitors: RecursiveVisitors<TransformState> = Object.fromEntries(
  Object.entries({ ...nativeVisitors, ...visitorsWithoutAncestors }).map(([type, visitor]) => {
    // acorn-walk selects the callback by the matching node or aggregate type.
    const callback = visitor as Visitor
    const withAncestors: Visitor = (node, state, c) => {
      const isNew = node !== state.ancestors[state.ancestors.length - 1]
      if (isNew) state.ancestors.push(node)
      callback(node, state, c)
      if (isNew) state.ancestors.pop()
    }
    return [type, withAncestors]
  }),
)

/** Keep the native-Node bootstrap independent of workspace packages' built exports. */

/**
 * Transform top-level await using Node's retained-declaration and boxed-result convention.
 * @param src - Type-stripped JavaScript ending in a newline, with any hashbang removed.
 * @returns Transformed source yielding undefined or { value }, or null when native errors apply.
 * @throws SyntaxError for invalid syntax or unsupported top-level disposable bindings.
 */
export const processTopLevelAwait = (src: string): string | null => {
  const wrapPrefix = '(async () => { '
  const wrapped = `${wrapPrefix}${src} })()`
  const edited = new MagicString(wrapped)
  const root = parseWrappedProgram(src, wrapped, wrapPrefix)
  if (!root) return null
  // The fixed prefix starts an expression statement and an arrow with a block body.
  const expression = (root.body[0] as ExpressionStatement).expression
  if (expression.type !== 'CallExpression' || expression.callee.type !== 'ArrowFunctionExpression') return null
  const body = expression.callee.body as BlockStatement
  const state: TransformState = {
    body,
    ancestors: [],
    hoistedDeclarationStatements: [],
    replace(from, to, str) {
      edited.overwrite(from, to, str)
    },
    prepend(node, str) {
      edited.prependRight(node.start, str)
    },
    append(node, str) {
      edited.appendLeft(node.end, str)
    },
    containsAwait: false,
    containsReturn: false,
  }

  recursive(body, state, visitors)

  // Do not transform if
  // 1. False alarm: there isn't actually an await expression.
  // 2. There is a top-level return, which is not allowed.
  if (!state.containsAwait || state.containsReturn) {
    return null
  }

  rewriteFinalStatement(state, body)

  return state.hoistedDeclarationStatements.join('') + edited.toString()
}
