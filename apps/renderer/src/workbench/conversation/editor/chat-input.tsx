import { LexicalTypeaheadMenuPlugin, MenuOption, type TriggerFn } from '@lexical/react/LexicalTypeaheadMenuPlugin'
import { DocumentPlugin } from './chat-editor-document.tsx'
import { ClipboardPlugin } from './chat-editor-clipboard.tsx'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { PlainTextPlugin } from '@lexical/react/LexicalPlainTextPlugin'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { $getSelection, $isRangeSelection, $isTextNode, COMMAND_PRIORITY_CRITICAL, INSERT_LINE_BREAK_COMMAND, KEY_DOWN_COMMAND, KEY_ESCAPE_COMMAND } from 'lexical'
import { Popover, PopoverAnchor, PopoverContent } from '@workspace/ui/components/popover'
import { Button } from '@workspace/ui/components/button'
import type { ChatDocument, ChatReference, ChatScope } from '@workspace/shared'
import { chatDocument } from '@workspace/shared/sessions'
import { ReferenceNode, $referenceNode, $writeDocument } from './chat-editor-nodes.ts'
import { useQuitState } from '../../../app/quit-state.ts'

export interface ChatInputProps {
  label?: string
  id?: string
  document: ChatDocument
  onDocumentChange: (document: ChatDocument) => void
  scope?: ChatScope
  disabled?: boolean
  placeholder?: string
  maxLength?: number
  required?: boolean
  onFiles?: (files: File[]) => void
  onReference?: (reference: ChatReference) => void
  onAttach?: () => void
  onStop?: () => void
  commands?: readonly ('plan' | 'plan-off' | 'compact')[]
}
interface Trigger {
  kind: '@' | '/'
  query: string
  key: string
  start: number
  end: number
}
interface Choice {
  id: string
  label: string
  detail: string
  reference?: ChatReference
  action?: 'attach' | 'clear' | 'stop'
  text?: string
}
class Candidate extends MenuOption {
  readonly choice: Choice
  constructor(choice: Choice) {
    super(choice.id)
    this.choice = choice
  }
}
const noChoices: Choice[] = []
/** Detect a word-boundary trigger in an ordinary text node, never inside a reference or URL. */
const $trigger = (): Trigger | null => {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null
  const node = selection.anchor.getNode()
  if (!$isTextNode(node) || node instanceof ReferenceNode) return null
  const text = node.getTextContent().slice(0, selection.anchor.offset)
  const match = /(?:^|\s)([@/])([^\s@/]{0,160})$/.exec(text)
  if (!match) return null
  return { kind: match[1] as '@' | '/', query: match[2]!, key: node.getKey(), start: text.length - match[2]!.length - 1, end: text.length }
}
/** Bind editor history, IME-safe keyboard routing, clipboard and a collision-aware candidate popup. */
const EditorBehavior = (props: ChatInputProps): ReactElement => {
  const [editor] = useLexicalComposerContext()
  const current = useRef(props)
  const composingUntil = useRef(0)
  const [trigger, setTrigger] = useState<Trigger | null>(null)
  const [result, setResult] = useState<{ key: string; choices: Choice[] }>({ key: '', choices: [] })
  const [notice, setNotice] = useState('')
  const queryKey = JSON.stringify([trigger?.kind, trigger?.query, trigger?.key, props.scope, !!props.onAttach, !!props.onStop, props.commands])
  const choices: Choice[] =
    trigger?.kind === '/'
      ? [
          ...(props.onAttach ? [{ id: 'attach', label: '/attach 添加附件', detail: '本地 UI · 选择已授权文件', action: 'attach' as const }] : []),
          { id: 'clear', label: '/clear 清空输入', detail: '本地 UI · 可撤销，保留附件', action: 'clear' as const },
          ...(props.onStop ? [{ id: 'stop', label: '/stop 请求停止', detail: '执行命令 · 请求原电脑停止当前任务', action: 'stop' as const }] : []),
          ...(props.commands ?? []).map((command): Choice =>
            command === 'compact'
              ? { id: command, label: '/compact 压缩上下文', detail: '空闲会话可用，不能携带附件', text: '/compact ' }
              : command === 'plan'
                ? { id: command, label: '/plan 规划模式', detail: '可在后面补充要求并携带附件', text: '/plan ' }
                : { id: command, label: '/plan off 退出规划', detail: '提交后生效，不能携带附件', text: '/plan off ' },
          ),
        ].filter((item): boolean => item.label.toLowerCase().includes(trigger.query.toLowerCase()))
      : result.key === queryKey
        ? result.choices
        : noChoices
  const querying = trigger?.kind === '@' && !!props.scope && result.key !== queryKey
  const menu = useRef({ trigger, choices })
  const listId = `${props.id ?? 'chat'}-candidates`
  useLayoutEffect((): void => {
    current.current = props
    menu.current = { trigger, choices }
  })
  useEffect((): (() => void) | undefined => {
    const scope = props.scope
    if (trigger?.kind !== '@' || !scope) return
    let stale = false
    /** Commit only results belonging to the active scope and trigger. */
    const publish = (choices: Choice[]): void => {
      if (!stale) {
        setResult({ key: queryKey, choices })
      }
    }
    const timer = setTimeout((): void => {
      void window
        .harness!.queryChatReferences({ ...scope, query: trigger.query })
        .then((refs): void => {
          if (!stale) {
            setNotice('')
            publish(
              refs.map((reference): Choice => ({
                id: `${reference.kind}:${reference.id}`,
                label: reference.label,
                detail: reference.kind === 'file' ? '文件 · 已授权快照' : reference.kind === 'folder' ? `文件夹 · 固定 ${reference.files.length} 个快照` : `会话 · 完成轮次 v${reference.version}`,
                reference,
              })),
            )
          }
        })
        .catch((): void => {
          if (!stale) {
            publish([])
            setNotice('候选读取失败，请重新输入 @ 重试。')
          }
        })
    }, 150)
    return (): void => {
      stale = true
      clearTimeout(timer)
    }
  }, [queryKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const options = useMemo(() => choices.map((choice) => new Candidate(choice)), [choices])
  const match = useCallback<TriggerFn>(() => {
    if (editor.isComposing()) return null
    const value = $trigger()
    return value ? { leadOffset: value.start, matchingString: value.query, replaceableString: `${value.kind}${value.query}` } : null
  }, [editor])
  const query = useCallback((): void => {
    const next = $trigger()
    setTrigger((previous) =>
      previous?.kind === next?.kind && previous?.query === next?.query && previous?.key === next?.key && previous?.start === next?.start && previous?.end === next?.end ? previous : next,
    )
  }, [])
  useEffect((): (() => void) => {
    const key = editor.registerCommand(
      KEY_DOWN_COMMAND,
      (event): boolean => {
        if (event.isComposing || event.keyCode === 229 || editor.isComposing() || Date.now() < composingUntil.current) return true
        if (event.key === 'Enter' && event.shiftKey) {
          event.preventDefault()
          editor.dispatchCommand(INSERT_LINE_BREAK_COMMAND, false)
          return true
        }
        const { trigger, choices } = menu.current
        const completeCommand = trigger?.kind === '/' && choices.some((choice): boolean => choice.text?.trim() === `/${trigger.query}`)
        if (trigger && choices.length && !event.shiftKey) {
          // The typeahead menu owns Enter while it has candidates; stop the form's native submit
          // even when the current Lexical version does not cancel the original event.
          if (event.key === 'Enter' && !completeCommand) {
            event.preventDefault()
            return false
          }
          if (event.key !== 'Enter') return false
        }
        if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
          event.preventDefault()
          editor.getRootElement()?.closest('form')?.requestSubmit()
          return true
        }
        return false
      },
      COMMAND_PRIORITY_CRITICAL,
    )
    const compositionEnd = (): void => {
      composingUntil.current = Date.now() + 30
    }
    const rootOff = editor.registerRootListener((root, previous): void => {
      previous?.removeEventListener('compositionend', compositionEnd)
      root?.addEventListener('compositionend', compositionEnd)
    })
    return (): void => {
      key()
      rootOff()
    }
  }, [editor])
  return (
    <>
      <DocumentPlugin {...props} onNotice={setNotice} />
      <ClipboardPlugin {...props} onNotice={setNotice} />
      <LexicalTypeaheadMenuPlugin<Candidate>
        options={options}
        triggerFn={match}
        onQueryChange={query}
        onClose={() => setTrigger(null)}
        onSelectOption={(option, node, close): void => {
          if (!node || editor.isComposing() || Date.now() < composingUntil.current) return
          const choice = option.choice
          if (choice.reference) node.replace($referenceNode(choice.reference))
          else if (choice.text) node.setTextContent(choice.text).selectEnd()
          else if (choice.action === 'clear') $writeDocument(chatDocument())
          else node.remove()
          close()
          editor.focus()
          if (choice.action === 'attach') current.current.onAttach?.()
          if (choice.action === 'stop') current.current.onStop?.()
        }}
        menuRenderFn={(anchor, { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex }): ReactElement => (
          <Popover
            open={!!trigger && !props.disabled}
            onOpenChange={(open): void => {
              if (!open) editor.dispatchCommand(KEY_ESCAPE_COMMAND, new KeyboardEvent('keydown', { key: 'Escape' }))
            }}
          >
            <PopoverAnchor asChild>
              <span className="chat-menu-anchor" />
            </PopoverAnchor>
            <PopoverContent
              className="chat-candidates"
              side="top"
              align="start"
              collisionPadding={12}
              onOpenAutoFocus={(event): void => event.preventDefault()}
              onCloseAutoFocus={(event): void => event.preventDefault()}
            >
              <p className="text-muted-foreground text-xs">{trigger?.kind === '@' ? '本机已授权范围 · ↑↓ 选择 · Enter 插入' : '↑↓ 选择 · Enter 确认 · Esc 关闭'}</p>
              <div
                id={listId}
                role="group"
                aria-label={trigger?.kind === '@' ? '引用候选' : '命令菜单'}
                ref={(element): void => {
                  // Radix portals the options outside Lexical's listbox; preserve its accessible ownership.
                  if (element) anchor.current?.setAttribute('aria-owns', listId)
                  else anchor.current?.removeAttribute('aria-owns')
                }}
              >
                {options.map((option, index): ReactElement => (
                  <Button
                    key={option.key}
                    id={`typeahead-item-${index}`}
                    ref={(element) => option.setRefElement(element)}
                    type="button"
                    role="option"
                    aria-selected={index === selectedIndex}
                    variant={index === selectedIndex ? 'secondary' : 'ghost'}
                    className="chat-candidate"
                    onMouseDown={(event): void => event.preventDefault()}
                    onMouseEnter={() => setHighlightedIndex(index)}
                    onClick={(): void => selectOptionAndCleanUp(option)}
                  >
                    <span className="truncate">{option.choice.label}</span>
                    <small>{option.choice.detail}</small>
                  </Button>
                ))}
                {!choices.length ? <p className="text-muted-foreground py-2 text-sm">{querying ? '正在查询已授权来源…' : '没有可用候选'}</p> : null}
              </div>
            </PopoverContent>
          </Popover>
        )}
      />
      {notice ? (
        <p role="status" className="composer-caption">
          {notice}
        </p>
      ) : null}
    </>
  )
}
/** Provide a bounded plain-text editor with atomic references, native selection and undo history. */
export const ChatInput = (input: ChatInputProps): ReactElement => {
  const preparing = useQuitState((state) => state.preparing)
  const props = { ...input, disabled: input.disabled || preparing }
  const [config] = useState(() => ({
    namespace: 'twilight-chat-v1',
    nodes: [ReferenceNode],
    editable: !props.disabled,
    onError: (error: Error): never => {
      throw error
    },
    editorState: (): void => $writeDocument(props.document),
  }))
  return (
    <div
      className="chat-editor-wrap"
      onDragOver={(event): void => {
        if (props.onFiles && event.dataTransfer.types.includes('Files')) event.preventDefault()
      }}
      onDrop={(event): void => {
        if (props.onFiles && event.dataTransfer.files.length) {
          event.preventDefault()
          if (!props.disabled) props.onFiles(Array.from(event.dataTransfer.files))
        }
      }}
    >
      <LexicalComposer initialConfig={config}>
        <PlainTextPlugin
          contentEditable={
            <ContentEditable
              id={props.id}
              className="chat-editor"
              data-slot="input-group-control"
              aria-label={props.label ?? '任务要求'}
              aria-multiline="true"
              onKeyDownCapture={(event): void => {
                const id = (event.target as HTMLElement).dataset.chatReference
                if (id && ['Enter', ' '].includes(event.key)) {
                  event.preventDefault()
                  event.stopPropagation()
                  const reference = props.document.parts.find((part): part is ChatReference => part.kind !== 'text' && part.id === id)
                  if (reference) props.onReference?.(reference)
                }
              }}
              aria-disabled={props.disabled}
              aria-required={props.required}
              onClick={(event): void => {
                const id = (event.target as HTMLElement).closest<HTMLElement>('[data-chat-reference]')?.dataset.chatReference
                const ref = props.document.parts.find((part): part is ChatReference => part.kind !== 'text' && part.id === id)
                if (ref) props.onReference?.(ref)
              }}
            />
          }
          placeholder={<div className="chat-placeholder">{props.placeholder ?? '输入要求，@ 引用资料，/ 查看命令…'}</div>}
          ErrorBoundary={LexicalErrorBoundary}
        />
        <HistoryPlugin />
        <EditorBehavior {...props} />
      </LexicalComposer>
    </div>
  )
}
