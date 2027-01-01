/**
 * Module: renderer/workbench/resources/ansi-parse
 * Responsibility: decode terminal output into safe text segments with bounded SGR styling.
 * Boundary: OSC/DCS/APC/PM/SOS strings, non-SGR escape sequences, C0/C1 controls and bidi controls never survive; only CSS-variable colors apply.
 */

export interface AnsiStyle {
  foreground?: number | undefined
  background?: number | undefined
  bold?: boolean | undefined
  dim?: boolean | undefined
  italic?: boolean | undefined
  underline?: boolean | undefined
}

export interface AnsiSegment {
  text: string
  style: AnsiStyle
}

interface AnsiState {
  foreground: number | undefined
  background: number | undefined
  bold: boolean
  dim: boolean
  italic: boolean
  underline: boolean
}

const emptyState = (): AnsiState => ({ foreground: undefined, background: undefined, bold: false, dim: false, italic: false, underline: false })

type SgrEffect = (state: AnsiState) => void

const indexedEffects = (base: number, apply: (state: AnsiState, index: number) => void): Array<[number, SgrEffect]> =>
  Array.from({ length: 8 }, (_, index): [number, SgrEffect] => [base + index, (state): void => apply(state, index)])

const sgrEffects = new Map<number, SgrEffect>([
  [
    0,
    (state): void => {
      Object.assign(state, emptyState())
    },
  ],
  ...[
    [1, 'bold'],
    [2, 'dim'],
    [3, 'italic'],
    [4, 'underline'],
  ].map(([code, key]): [number, SgrEffect] => [
    code as number,
    (state): void => {
      state[key as 'bold' | 'dim' | 'italic' | 'underline'] = true
    },
  ]),
  [
    22,
    (state): void => {
      state.bold = false
      state.dim = false
    },
  ],
  [
    23,
    (state): void => {
      state.italic = false
    },
  ],
  [
    24,
    (state): void => {
      state.underline = false
    },
  ],
  [
    39,
    (state): void => {
      state.foreground = undefined
    },
  ],
  [
    49,
    (state): void => {
      state.background = undefined
    },
  ],
  ...indexedEffects(30, (state, index): void => {
    state.foreground = index
  }),
  ...indexedEffects(90, (state, index): void => {
    state.foreground = index + 8
  }),
  ...indexedEffects(40, (state, index): void => {
    state.background = index
  }),
  ...indexedEffects(100, (state, index): void => {
    state.background = index + 8
  }),
])

const extendedColorSkip = (params: number[], index: number, code: number): number => {
  if (code !== 38 && code !== 48) return 0
  const mode = params[index + 1]
  if (mode === 5) return 2
  if (mode === 2) return 4
  return 1
}

const maxSgrParams = 256

const applySgr = (state: AnsiState, rawParams: string): AnsiState => {
  const params = rawParams.trim().length
    ? rawParams
        .split(';')
        .slice(0, maxSgrParams)
        .map((value): number => {
          const parsed = Number.parseInt(value, 10)
          return Number.isNaN(parsed) ? 0 : parsed
        })
    : [0]
  return params.reduce(
    (current: { state: AnsiState; skip: number }, code, index): { state: AnsiState; skip: number } => {
      if (current.skip > 0) return { state: current.state, skip: current.skip - 1 }
      const skip = extendedColorSkip(params, index, code)
      if (skip) return { state: current.state, skip }
      sgrEffects.get(code)?.(current.state)
      return current
    },
    { state: { ...state }, skip: 0 },
  ).state
}

const ESCAPE = 27
const BEL = 7
const BACKSLASH = 92
const C1_START = 0x80
const C1_END = 0x9f
const C1_DCS = 0x90
const C1_SOS = 0x98
const C1_CSI = 0x9b
const C1_ST = 0x9c
const C1_OSC = 0x9d
const C1_PM = 0x9e
const C1_APC = 0x9f
const ESCAPE_BRACKET = 0x5b
const ESCAPE_OSC = 0x5d
const ESCAPE_DCS = 0x50
const ESCAPE_SOS = 0x58
const ESCAPE_PM = 0x5e
const ESCAPE_APC = 0x5f
const CSI_FINAL_M = 109
const CSI_LOWER_BODY = 0x20
const CSI_UPPER_BODY = 0x3f
const CSI_LOWER_FINAL = 0x40
const CSI_UPPER_FINAL = 0x7e
const ESCAPE_INTERMEDIATE_LOWER = 0x20
const ESCAPE_INTERMEDIATE_UPPER = 0x2f
const ESCAPE_FINAL_LOWER = 0x30
const ESCAPE_FINAL_UPPER = 0x7e

/** Bound direct parser calls; process output is already tail-limited before rendering. */
export const ansiInputLimit = 131072

/** Bound interactive span trees; further styled runs collapse into one plain tail segment. */
export const ansiSegmentLimit = 1024

const isCsiBody = (code: number): boolean => code >= CSI_LOWER_BODY && code <= CSI_UPPER_BODY
const isCsiFinal = (code: number): boolean => code >= CSI_LOWER_FINAL && code <= CSI_UPPER_FINAL
const isEscapeIntermediate = (code: number): boolean => code >= ESCAPE_INTERMEDIATE_LOWER && code <= ESCAPE_INTERMEDIATE_UPPER
const isEscapeFinal = (code: number): boolean => code >= ESCAPE_FINAL_LOWER && code <= ESCAPE_FINAL_UPPER
const isTerminalControl = (code: number): boolean => (code < 0x20 ? code !== 9 && code !== 10 : code === 0x7f || (code >= C1_START && code <= C1_END))
const isC1SequenceStarter = (code: number): boolean => code === C1_CSI || code === C1_OSC || code === C1_DCS || code === C1_SOS || code === C1_PM || code === C1_APC
const isBidiControl = (code: number): boolean => code === 0x061c || code === 0x200e || code === 0x200f || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)

const scanCsi = (text: string, start: number, endLimit = text.length): number => {
  let index = start
  while (index < endLimit && isCsiBody(text.charCodeAt(index))) index += 1
  if (index < endLimit && isCsiFinal(text.charCodeAt(index))) return index + 1
  if (index >= endLimit) return endLimit < text.length ? endLimit + 1 : text.length
  return index
}

const scanControlString = (text: string, start: number, allowBel: boolean, endLimit = text.length): number => {
  let index = start
  while (index < endLimit) {
    const code = text.charCodeAt(index)
    if ((allowBel && code === BEL) || code === C1_ST) return index + 1
    if (code === ESCAPE && index + 1 < endLimit && text.charCodeAt(index + 1) === BACKSLASH) return index + 2
    index += 1
  }
  return endLimit < text.length ? endLimit + 1 : text.length
}

const scanEscape = (text: string, index: number, endLimit = text.length): number => {
  let cursor = index + 1
  while (cursor < endLimit && isEscapeIntermediate(text.charCodeAt(cursor))) cursor += 1
  if (cursor < endLimit && isEscapeFinal(text.charCodeAt(cursor))) return cursor + 1
  if (cursor >= endLimit) return endLimit < text.length ? endLimit + 1 : text.length
  return cursor
}

interface ParsedSequence {
  end: number
  sgrParams: string | null
}

const readSequence = (text: string, index: number, endLimit = text.length): ParsedSequence => {
  const code = text.charCodeAt(index)
  if (code === ESCAPE) {
    const next = text.charCodeAt(index + 1)
    if (next === ESCAPE_BRACKET) {
      const end = scanCsi(text, index + 2, endLimit)
      const sgrParams = end > index + 2 && end <= endLimit && text.charCodeAt(end - 1) === CSI_FINAL_M ? text.slice(index + 2, end - 1) : null
      return { end, sgrParams }
    }
    if (next === ESCAPE_OSC) return { end: scanControlString(text, index + 2, true, endLimit), sgrParams: null }
    if (next === ESCAPE_DCS || next === ESCAPE_SOS || next === ESCAPE_PM || next === ESCAPE_APC) {
      return { end: scanControlString(text, index + 2, false, endLimit), sgrParams: null }
    }
    return { end: scanEscape(text, index, endLimit), sgrParams: null }
  }
  if (code === C1_CSI) return { end: scanCsi(text, index + 1, endLimit), sgrParams: null }
  if (code === C1_OSC) return { end: scanControlString(text, index + 1, true, endLimit), sgrParams: null }
  if (code === C1_DCS || code === C1_SOS || code === C1_PM || code === C1_APC) {
    return { end: scanControlString(text, index + 1, false, endLimit), sgrParams: null }
  }
  return { end: index + 1, sgrParams: null }
}

const styleFromState = (state: AnsiState): AnsiStyle => ({
  foreground: state.foreground,
  background: state.background,
  bold: state.bold || undefined,
  dim: state.dim || undefined,
  italic: state.italic || undefined,
  underline: state.underline || undefined,
})

const stylesEqual = (left: AnsiStyle, right: AnsiStyle): boolean =>
  left.foreground === right.foreground &&
  left.background === right.background &&
  left.bold === right.bold &&
  left.dim === right.dim &&
  left.italic === right.italic &&
  left.underline === right.underline

const safeHeadEnd = (text: string, limit: number): number => {
  let index = 0
  while (index < limit && index < text.length) {
    const code = text.charCodeAt(index)
    if (code === ESCAPE || isC1SequenceStarter(code)) {
      const end = readSequence(text, index, limit).end
      if (end > limit) return index
      index = end
      continue
    }
    if (code >= 0xd800 && code <= 0xdbff && index + 1 === limit && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) return index
    }
    index += 1
  }
  return index
}

/** Slice a bounded ANSI tail without starting inside a control sequence or UTF-16 surrogate pair. */
export const truncateAnsiTail = (text: string, limit: number): string => {
  if (limit <= 0) return ''
  if (text.length <= limit) return text
  const cut = text.length - limit
  let start = cut
  let index = 0
  while (index < cut) {
    const code = text.charCodeAt(index)
    if (code === ESCAPE || isC1SequenceStarter(code)) {
      const end = readSequence(text, index).end
      if (end > cut) {
        start = end
        break
      }
      index = end
      continue
    }
    index += 1
  }
  if (start >= text.length) return ''
  const first = text.charCodeAt(start)
  if (first >= 0xdc00 && first <= 0xdfff) {
    start += 1
    if (start >= text.length) return ''
  }
  return text.slice(start)
}

/** Incremental safe ANSI scanner state for bounded streaming sources such as process output. */
export interface AnsiStreamState {
  mode: 'text' | 'esc' | 'intermediate' | 'csi' | 'string'
  csiBody: string
  csiOverflow: boolean
  csiSgr: boolean
  allowBel: boolean
  pendingEsc: boolean
}

/** Create the initial state for pushAnsiStream. */
export const createAnsiStreamState = (): AnsiStreamState => ({
  mode: 'text',
  csiBody: '',
  csiOverflow: false,
  csiSgr: false,
  allowBel: false,
  pendingEsc: false,
})

const maxStoredSgrBody = 4096

/** Feed one chunk into a bounded ANSI scanner, returning complete safe text and the next state. */
export const pushAnsiStream = (state: AnsiStreamState, input: string): { state: AnsiStreamState; text: string } => {
  let { mode, csiBody, csiOverflow, csiSgr, allowBel, pendingEsc } = state
  const output: string[] = []
  let index = 0
  while (index < input.length) {
    const code = input.charCodeAt(index)
    if (mode === 'text') {
      if (code === ESCAPE) {
        mode = 'esc'
        index += 1
        continue
      }
      if (isC1SequenceStarter(code)) {
        if (code === C1_CSI) {
          mode = 'csi'
          csiBody = ''
          csiOverflow = false
          csiSgr = false
        } else {
          mode = 'string'
          allowBel = code === C1_OSC
          pendingEsc = false
        }
        index += 1
        continue
      }
      if (isTerminalControl(code) || isBidiControl(code)) {
        index += 1
        continue
      }
      let end = index + 1
      while (end < input.length) {
        const next = input.charCodeAt(end)
        if (next === ESCAPE || isC1SequenceStarter(next) || isTerminalControl(next) || isBidiControl(next)) break
        end += 1
      }
      output.push(input.slice(index, end))
      index = end
      continue
    }
    if (mode === 'esc') {
      if (code === ESCAPE_BRACKET) {
        mode = 'csi'
        csiBody = ''
        csiOverflow = false
        csiSgr = true
        index += 1
        continue
      }
      if (code === ESCAPE_OSC || code === ESCAPE_DCS || code === ESCAPE_SOS || code === ESCAPE_PM || code === ESCAPE_APC) {
        mode = 'string'
        allowBel = code === ESCAPE_OSC
        pendingEsc = false
        index += 1
        continue
      }
      if (isEscapeIntermediate(code)) {
        mode = 'intermediate'
        index += 1
        continue
      }
      if (isEscapeFinal(code)) {
        mode = 'text'
        index += 1
        continue
      }
      mode = 'text'
      continue
    }
    if (mode === 'intermediate') {
      if (isEscapeIntermediate(code)) {
        index += 1
        continue
      }
      if (isEscapeFinal(code)) {
        mode = 'text'
        index += 1
        continue
      }
      mode = 'text'
      continue
    }
    if (mode === 'csi') {
      if (isCsiBody(code)) {
        if (!csiOverflow) {
          if (csiBody.length >= maxStoredSgrBody) {
            csiOverflow = true
            csiBody = ''
          } else {
            csiBody += input[index]
          }
        }
        index += 1
        continue
      }
      if (isCsiFinal(code)) {
        if (csiSgr && code === CSI_FINAL_M && !csiOverflow) output.push(`\u001b[${csiBody}m`)
        mode = 'text'
        csiBody = ''
        csiOverflow = false
        csiSgr = false
        index += 1
        continue
      }
      mode = 'text'
      csiBody = ''
      csiOverflow = false
      csiSgr = false
      continue
    }
    if (code === ESCAPE) {
      pendingEsc = true
      index += 1
      continue
    }
    if (pendingEsc) {
      pendingEsc = false
      if (code === BACKSLASH) {
        mode = 'text'
        allowBel = false
        index += 1
        continue
      }
    }
    if ((allowBel && code === BEL) || code === C1_ST) {
      mode = 'text'
      allowBel = false
      index += 1
      continue
    }
    index += 1
  }
  return { state: { mode, csiBody, csiOverflow, csiSgr, allowBel, pendingEsc }, text: output.join('') }
}

/** Strip all terminal control sequences except safe SGR state, keeping printable text intact. */
export const parseAnsi = (text: string): AnsiSegment[] => {
  const endLimit = text.length > ansiInputLimit ? safeHeadEnd(text, ansiInputLimit) : text.length
  const bounded = endLimit === text.length ? text : text.slice(0, endLimit)
  const segments: AnsiSegment[] = []
  const overflow: string[] = []
  let state = emptyState()
  let buffer = ''
  const pushText = (value: string, sourceState: AnsiState): void => {
    if (!value) return
    if (segments.length >= ansiSegmentLimit) {
      overflow.push(value)
      return
    }
    const style = styleFromState(sourceState)
    const last = segments[segments.length - 1]
    if (last && stylesEqual(last.style, style)) {
      last.text += value
      return
    }
    segments.push({ text: value, style })
  }
  const flush = (): void => {
    pushText(buffer, state)
    buffer = ''
  }
  let index = 0
  while (index < bounded.length) {
    const code = bounded.charCodeAt(index)
    if (code === ESCAPE || isC1SequenceStarter(code)) {
      flush()
      const sequence = readSequence(bounded, index)
      if (sequence.sgrParams !== null) state = applySgr(state, sequence.sgrParams)
      index = sequence.end
      continue
    }
    if (!isTerminalControl(code) && !isBidiControl(code)) buffer += bounded[index]
    index += 1
  }
  flush()
  if (overflow.length) {
    const style = styleFromState(emptyState())
    const last = segments[segments.length - 1]
    const overflowText = overflow.join('')
    if (last && stylesEqual(last.style, style)) last.text += overflowText
    else segments.push({ text: overflowText, style })
  }
  return segments
}
