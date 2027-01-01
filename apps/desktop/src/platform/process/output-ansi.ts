/** Incremental scanner state mirroring the renderer ANSI stream parser across process output chunks. */
export interface OutputAnsiState {
  mode: 'text' | 'esc' | 'intermediate' | 'csi' | 'string'
  allowBel: boolean
  pendingEsc: boolean
}

export const processOutputByteLimit = 131072
export const processOutputChunkLimit = 8192
/** C1 ST exits every open parser state; ESC[0m also resets accumulated renderer SGR styling. */
export const processOutputResetMarker = '\u009c'
export const processOutputStyledResetMarker = '\u009c\u001b[0m'

export const outputAnsiText = (): OutputAnsiState => ({ mode: 'text', allowBel: false, pendingEsc: false })

export const advanceOutputAnsi = (state: OutputAnsiState, text: string, stopAtText: boolean): { state: OutputAnsiState; index: number } => {
  let { mode, allowBel, pendingEsc } = state
  let index = 0
  const snapshot = (): OutputAnsiState => ({ mode, allowBel, pendingEsc })
  while (index < text.length) {
    if (stopAtText && mode === 'text') return { state: snapshot(), index }
    const code = text.charCodeAt(index)
    if (mode === 'text') {
      if (code === 0x1b) {
        mode = 'esc'
        index += 1
        continue
      }
      if (code === 0x9b) {
        mode = 'csi'
        allowBel = false
        pendingEsc = false
        index += 1
        continue
      }
      if (code === 0x90 || code === 0x98 || code === 0x9d || code === 0x9e || code === 0x9f) {
        mode = 'string'
        allowBel = code === 0x9d
        pendingEsc = false
        index += 1
        continue
      }
      index += 1
      continue
    }
    if (mode === 'esc') {
      if (code === 0x5b) {
        mode = 'csi'
        pendingEsc = false
        index += 1
        continue
      }
      if (code === 0x5d || code === 0x50 || code === 0x58 || code === 0x5e || code === 0x5f) {
        mode = 'string'
        allowBel = code === 0x5d
        pendingEsc = false
        index += 1
        continue
      }
      if (code >= 0x20 && code <= 0x2f) {
        mode = 'intermediate'
        index += 1
        continue
      }
      if (code >= 0x30 && code <= 0x7e) {
        mode = 'text'
        index += 1
        continue
      }
      mode = 'text'
      continue
    }
    if (mode === 'intermediate') {
      if (code >= 0x20 && code <= 0x2f) {
        index += 1
        continue
      }
      if (code >= 0x30 && code <= 0x7e) {
        mode = 'text'
        index += 1
        continue
      }
      mode = 'text'
      continue
    }
    if (mode === 'csi') {
      if (code >= 0x20 && code <= 0x3f) {
        index += 1
        continue
      }
      if (code >= 0x40 && code <= 0x7e) {
        mode = 'text'
        index += 1
        continue
      }
      mode = 'text'
      continue
    }
    if (code === 0x1b) {
      pendingEsc = true
      index += 1
      continue
    }
    if (pendingEsc) {
      pendingEsc = false
      if (code === 0x5c) {
        mode = 'text'
        allowBel = false
        index += 1
        continue
      }
    }
    if ((allowBel && code === 0x07) || code === 0x9c) {
      mode = 'text'
      allowBel = false
      index += 1
      continue
    }
    index += 1
  }
  return { state: snapshot(), index: text.length }
}
