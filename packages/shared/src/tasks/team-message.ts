/** DSH counts the serialized content blocks, including the authenticated sender prefix. */
export const teamMessageLimit = 65_536
export type TeamMessageContent = [{ type: 'text'; text: string }, { type: 'text'; text: string }]
export const teamMessageContent = (sender: string, message: string): TeamMessageContent => [
  { type: 'text', text: `Team message from ${sender}:` },
  { type: 'text', text: message },
]
export const teamMessageBytes = (content: readonly { type: 'text'; text: string }[]): number => new TextEncoder().encode(JSON.stringify(content)).byteLength
