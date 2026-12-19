/**
 * Module: execution/ptc/ptc-script-await-transform
 * Responsibility: top-level-await transformation helpers adapted from Node.js repl await handling.
 * Boundary: operates only on parsed script AST and MagicString edits; no evaluator execution.
 */
import { Parser, type AnyNode, type BlockStatement, type Pattern, type Position, type Program, type Statement, type VariableDeclaration, type VariableDeclarator } from 'acorn'
import { base, type RecursiveVisitors, type WalkerCallback } from 'acorn-walk'

/** Mutable transform state threaded through acorn-walk visitors. */
export interface TransformState {
  body: BlockStatement
  ancestors: AnyNode[]
  hoistedDeclarationStatements: string[]
  replace(from: number, to: number, str: string): void
  prepend(node: AnyNode, str: string): void
  append(node: AnyNode, str: string): void
  containsAwait: boolean
  containsReturn: boolean
}

const nativeVisitors = base as Required<RecursiveVisitors<TransformState>>

/** Determine whether the current visit parent is the wrapped async body. */
export const isTopLevelDeclaration = (state: TransformState): boolean => state.ancestors[state.ancestors.length - 2] === state.body

const assertNever = (value: never): never => {
  throw new Error(`Unexpected declaration pattern: ${String(value)}`)
}

const registerVariableDeclarationIdentifiers = (node: Pattern, variableKind: VariableDeclaration['kind'], target: [['var', string[]], ['let', string[]]]): void => {
  switch (node.type) {
    case 'Identifier':
      target[variableKind === 'var' ? 0 : 1][1].push(node.name)
      break
    case 'ObjectPattern':
      node.properties.forEach((property) => {
        registerVariableDeclarationIdentifiers(property.type === 'RestElement' ? property.argument : property.value, variableKind, target)
      })
      break
    case 'ArrayPattern':
      node.elements.forEach((element) => {
        if (element) registerVariableDeclarationIdentifiers(element, variableKind, target)
      })
      break
    // Acorn exposes defaults and rest elements as separate binding nodes.
    case 'AssignmentPattern':
      registerVariableDeclarationIdentifiers(node.left, variableKind, target)
      break
    case 'RestElement':
      registerVariableDeclarationIdentifiers(node.argument, variableKind, target)
      break

    case 'MemberExpression':
      throw new SyntaxError('A declaration cannot bind a member expression')

    default:
      return assertNever(node)
  }
}

/** Box variable declarations and hoist their bindings for the wrapped async body. */
export const boxVariableDeclaration = (node: VariableDeclaration, state: TransformState, c: WalkerCallback<TransformState>): void => {
  const variableKind = node.kind
  if (variableKind === 'await using') state.containsAwait = true
  const parent = state.ancestors[state.ancestors.length - 2]
  const isIterableForDeclaration = parent !== undefined && ['ForOfStatement', 'ForInStatement'].includes(parent.type)

  if (variableKind === 'var' || isTopLevelDeclaration(state)) {
    // Disposable bindings cannot outlive the async body's disposal scope.
    if (variableKind === 'using' || variableKind === 'await using') {
      throw new SyntaxError('Put using declarations inside a block; Script evaluations do not retain disposable bindings')
    }
    state.replace(node.start, node.start + variableKind.length, variableKind === 'var' && isIterableForDeclaration ? '' : 'void' + (node.declarations.length === 1 ? '' : ' ('))

    if (!isIterableForDeclaration) {
      node.declarations.forEach((decl) => {
        state.prepend(decl, '(')
        state.append(decl, decl.init ? ')' : '=undefined)')
      })

      if (node.declarations.length !== 1) {
        state.append(node.declarations[node.declarations.length - 1] as VariableDeclarator, ')')
      }
    }

    const variableIdentifiersToHoist: [['var', string[]], ['let', string[]]] = [
      ['var', []],
      ['let', []],
    ]
    node.declarations.forEach((decl) => {
      registerVariableDeclarationIdentifiers(decl.id, variableKind, variableIdentifiersToHoist)
    })

    variableIdentifiersToHoist.forEach(({ 0: kind, 1: identifiers }) => {
      if (identifiers.length > 0) {
        state.hoistedDeclarationStatements.push(`${kind} ${identifiers.join(', ')}; `)
      }
    })
  }

  nativeVisitors.VariableDeclaration(node, state, c)
}

/** Parse the wrapped script, translating acorn errors only when they correspond to a real await position. */
export const parseWrappedProgram = (src: string, wrapped: string, wrapPrefix: string): Program | null => {
  try {
    return Parser.parse(wrapped, { ecmaVersion: 'latest' })
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error
    // Acorn syntax errors include offsets and positions; batches cannot request more REPL input.
    const e = error as SyntaxError & { pos: number; loc: Position }
    // If the parse error is before the first "await", then use the execution
    // error. Otherwise we must emit this parse error, making it look like a
    // proper syntax error.
    const awaitPos = src.indexOf('await')
    const errPos = e.pos - wrapPrefix.length
    if (awaitPos > errPos) return null
    // Convert keyword parse errors on await into their original errors when
    // possible.
    if (errPos === awaitPos + 6 && e.message.includes('Expecting Unicode escape sequence')) return null
    if (errPos === awaitPos + 7 && e.message.includes('Unexpected token')) return null
    const line = e.loc.line
    const column = line === 1 ? e.loc.column - wrapPrefix.length : e.loc.column
    let message = '\n' + (src.split('\n', line)[line - 1] as string) + '\n' + ' '.repeat(column) + '^\n\n' + e.message.replace(/ \([^)]+\)/, '')
    // V8 unexpected token errors include the token string.
    if (message.endsWith('Unexpected token')) {
      message +=
        " '" +
        // Wrapper end may cause acorn to report error position after the source
        ((src[e.pos - wrapPrefix.length] ?? src[src.length - 1]) as string) +
        "'"
    }
    throw new SyntaxError(message, { cause: error })
  }
}

/** Rewrite the final top-level expression statement into a boxed return value. */
export const rewriteFinalStatement = (state: TransformState, body: BlockStatement): void => {
  for (let i = body.body.length - 1; i >= 0; i--) {
    const node = body.body[i] as Statement
    if (node.type === 'EmptyStatement') continue
    if (node.type === 'ExpressionStatement') {
      // For an expression statement of the form
      // ( expr ) ;
      // ^^^^^^^^^^   // node
      //   ^^^^       // node.expression
      //
      // We do not want the left parenthesis before the `return` keyword;
      // therefore we prepend the `return (` to `node`.
      //
      // On the other hand, we do not want the right parenthesis after the
      // semicolon. Since there can only be more right parentheses between
      // node.expression.end and the semicolon, appending one more to
      // node.expression should be fine.
      //
      // We also create a wrapper object around the result of the expression.
      // Consider an expression of the form `(await x).y`. If we just return
      // this expression from an async function, the caller will await `y`, too,
      // if it evaluates to a Promise. Instead, we return
      // `{ value: ((await x).y) }`, which allows the caller to retrieve the
      // awaited value correctly.
      state.prepend(node.expression, '{ value: (')
      state.prepend(node, 'return ')
      state.append(node.expression, ') }')
    }
    break
  }
}
