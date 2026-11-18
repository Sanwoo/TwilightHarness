import {
  $applyNodeReplacement,
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isElementNode,
  $isLineBreakNode,
  $isTextNode,
  TextNode,
  type EditorConfig,
  type LexicalNode,
  type NodeKey,
  type SerializedTextNode,
  type SerializedLexicalNode,
} from 'lexical'
import type { ChatDocument, ChatReference } from '@workspace/shared'
import { ChatReferenceSchema } from '@workspace/shared/sessions'
import { parseDto } from '@workspace/shared/common'

type SerializedReference = SerializedTextNode & { reference: ChatReference }
/** Lexical requires node subclasses; token mode makes a stable reference one edit/delete unit. */
export class ReferenceNode extends TextNode {
  __reference: ChatReference
  /** Construct a token from a validated identity, never from its visible label. */
  constructor(reference: ChatReference, key?: NodeKey) {
    super(`@${reference.label}`, key)
    this.__reference = reference
    this.__mode = 1
  }
  /** Register the closed node type with Lexical. */
  static getType = (): string => 'twilight-reference'
  /** Preserve immutable identity across undo snapshots. */
  static clone = (node: ReferenceNode): ReferenceNode => new ReferenceNode(node.__reference, node.__key)
  /** Revalidate copied structured data before creating a token. */
  static importJSON = (node: SerializedReference): ReferenceNode => $referenceNode(parseDto(ChatReferenceSchema, node.reference))
  /** Persist the stable reference along with Lexical's versioned text envelope. */
  exportJSON = (): SerializedReference => ({ ...super.exportJSON(), type: 'twilight-reference', version: 1, reference: this.__reference })
  /** Add semantic presentation only; resource opening remains in the React host. */
  createDOM = (config: EditorConfig): HTMLElement => {
    const element = super.createDOM(config)
    element.classList.add('chat-reference')
    element.dataset.chatReference = this.__reference.id
    if (this.__reference.kind === 'file') {
      element.tabIndex = 0
      element.setAttribute('role', 'button')
      element.setAttribute('aria-label', `预览引用 ${this.__reference.label}`)
    }
    element.title = `${this.__reference.kind} · ${this.__reference.id}`
    return element
  }
  /** Prevent inline text merging across the leading edge of an atomic token. */
  canInsertTextBefore = (): boolean => false
  /** Prevent inline text merging across the trailing edge of an atomic token. */
  canInsertTextAfter = (): boolean => false
}
/** Create a registered atomic reference inside an editor update. */
export const $referenceNode = (reference: ChatReference): ReferenceNode => $applyNodeReplacement(new ReferenceNode(reference))
/** Convert only the product's finite document vocabulary into editable nodes. */
export const $partNodes = (parts: ChatDocument['parts']): LexicalNode[] =>
  parts.flatMap((part): LexicalNode[] =>
    part.kind === 'text'
      ? part.text.split('\n').flatMap((text, index): LexicalNode[] => [...(index ? [$createLineBreakNode()] : []), ...(text ? [$createTextNode(text)] : [])])
      : [$referenceNode(part)],
  )
/** Replace editor contents on hydration or an acknowledged external reset. */
export const $writeDocument = (document: ChatDocument): void => {
  $getRoot()
    .clear()
    .append($createParagraphNode().append(...$partNodes(document.parts)))
}
/** Serialize visible nodes without leaking editor selection, HTML or executable configuration. */
export const $readParts = (): ChatDocument['parts'] => {
  const parts: ChatDocument['parts'] = []
  /** Coalesce adjacent text into a compact, predictable wire representation. */
  const append = (text: string): void => {
    const last = parts.at(-1)
    if (last?.kind === 'text') last.text += text
    else if (text) parts.push({ kind: 'text', text })
  }
  /** Visit only the node types registered by this editor. */
  const visit = (node: LexicalNode): void => {
    if (node instanceof ReferenceNode) parts.push(node.__reference)
    else if ($isTextNode(node)) append(node.getTextContent())
    else if ($isLineBreakNode(node)) append('\n')
    else if ($isElementNode(node)) node.getChildren().forEach(visit)
  }
  $getRoot()
    .getChildren()
    .forEach((node, index): void => {
      if (index) append('\n')
      visit(node)
    })
  return parts
}
/** Decode a selected Lexical fragment into our own clipboard schema, discarding all styling. */
export const clipboardParts = (nodes: SerializedLexicalNode[]): ChatDocument['parts'] =>
  nodes.flatMap((node): ChatDocument['parts'] => {
    if (node.type === 'twilight-reference' && 'reference' in node) return [parseDto(ChatReferenceSchema, node.reference)]
    if (node.type === 'text' && 'text' in node && typeof node.text === 'string') return [{ kind: 'text', text: node.text }]
    if (node.type === 'linebreak') return [{ kind: 'text', text: '\n' }]
    if ('children' in node && Array.isArray(node.children)) return [...clipboardParts(node.children as SerializedLexicalNode[]), { kind: 'text', text: '\n' }]
    return []
  })
