/**
 * Module: renderer/workbench/conversation/editor/chat-input-behavior
 * Responsibility: Lexical keyboard/IME routing, clipboard, reference lookup and candidate popup behavior.
 * Boundary: renders inside Lexical composer; main owns authorization checks.
 */
import { desktopClient } from '../../../app/clients/sessions.ts'
import { LexicalTypeaheadMenuPlugin, type TriggerFn } from '@lexical/react/LexicalTypeaheadMenuPlugin'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { $writeDocument, $referenceNode } from './chat-editor-nodes'
import { COMMAND_PRIORITY_CRITICAL, INSERT_LINE_BREAK_COMMAND, KEY_DOWN_COMMAND, KEY_ESCAPE_COMMAND, type TextNode } from 'lexical'
import { chatDocument } from '@workspace/shared/sessions'
import { DocumentPlugin } from './chat-editor-document.tsx'
import { ClipboardPlugin } from './chat-editor-clipboard.tsx'
import { Candidate, noChoices, $trigger, type Choice, type Trigger } from './chat-input-candidates'
import type { ChatInputProps } from './chat-input-types'
import { CandidateMenu } from './chat-input-candidates-menu.tsx'

type ChatEditor = ReturnType<typeof useLexicalComposerContext>[0]
type CandidateResult = { key: string; choices: Choice[] }
type EditorMenu = { current: { trigger: Trigger | null; choices: Choice[] } }

const resolveChoices = (props: ChatInputProps, trigger: Trigger | null, result: CandidateResult, queryKey: string): Choice[] =>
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

const useReferenceLookup = (props: ChatInputProps, trigger: Trigger | null, queryKey: string, setResult: (result: CandidateResult) => void, setNotice: (message: string) => void): void => {
  const loadReferences = useEffectEvent((isCurrent: () => boolean): void => {
    const scope = props.scope
    if (trigger?.kind !== '@' || !scope) return
    /** Commit only results belonging to the active scope and trigger. */
    const publish = (choices: Choice[]): void => {
      if (isCurrent()) setResult({ key: queryKey, choices })
    }
    void desktopClient
      .queryChatReferences({ ...scope, query: trigger.query })
      .then((refs): void => {
        if (isCurrent()) {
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
        if (isCurrent()) {
          publish([])
          setNotice('候选读取失败，请重新输入 @ 重试。')
        }
      })
  })
  useEffect((): (() => void) => {
    let current = true
    const timer = setTimeout((): void => {
      loadReferences(() => current)
    }, 150)
    return (): void => {
      current = false
      clearTimeout(timer)
    }
  }, [queryKey])
}

const useEditorKeyboard = (editor: ChatEditor, menu: EditorMenu, composingUntil: { current: number }): void => {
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
  }, [editor, menu, composingUntil])
}

const selectCandidate = ({
  editor,
  composingUntil,
  current,
  option,
  node,
  close,
}: {
  editor: ChatEditor
  composingUntil: { current: number }
  current: { current: ChatInputProps }
  option: Candidate
  node: TextNode | null
  close: () => void
}): void => {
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
}

const triggerMatch = (editor: ChatEditor): ReturnType<TriggerFn> => {
  if (editor.isComposing()) return null
  const value = $trigger()
  return value ? { leadOffset: value.start, matchingString: value.query, replaceableString: `${value.kind}${value.query}` } : null
}

const sameTrigger = (previous: Trigger | null, next: Trigger | null): boolean =>
  previous?.kind === next?.kind && previous?.query === next?.query && previous?.key === next?.key && previous?.start === next?.start && previous?.end === next?.end

const applyTriggerQuery = (setTrigger: (updater: (previous: Trigger | null) => Trigger | null) => void): void => {
  const next = $trigger()
  setTrigger((previous) => (sameTrigger(previous, next) ? previous : next))
}

const dismissSearch = (editor: ChatEditor): void => {
  editor.dispatchCommand(KEY_ESCAPE_COMMAND, new KeyboardEvent('keydown', { key: 'Escape' }))
}

/** Bind editor history, IME-safe keyboard routing, clipboard and a collision-aware candidate popup. */
export const EditorBehavior = (props: ChatInputProps): ReactElement => {
  const [editor] = useLexicalComposerContext()
  const current = useRef(props)
  const composingUntil = useRef(0)
  const [trigger, setTrigger] = useState<Trigger | null>(null)
  const [result, setResult] = useState<CandidateResult>({ key: '', choices: [] })
  const [notice, setNotice] = useState('')
  const queryKey = JSON.stringify([trigger?.kind, trigger?.query, trigger?.key, props.scope, !!props.onAttach, !!props.onStop, props.commands])
  const choices = resolveChoices(props, trigger, result, queryKey)
  const querying = trigger?.kind === '@' && !!props.scope && result.key !== queryKey
  const menu = useRef({ trigger, choices })
  const listId = `${props.id ?? 'chat'}-candidates`
  useLayoutEffect((): void => {
    current.current = props
    menu.current = { trigger, choices }
  })
  useReferenceLookup(props, trigger, queryKey, setResult, setNotice)
  const options = useMemo(() => choices.map((choice) => new Candidate(choice)), [choices])
  const match = useCallback<TriggerFn>(() => triggerMatch(editor), [editor])
  const query = useCallback((): void => applyTriggerQuery(setTrigger), [])
  useEditorKeyboard(editor, menu, composingUntil)
  const dismissMenu = (): void => dismissSearch(editor)
  return (
    <>
      <DocumentPlugin {...props} onNotice={setNotice} />
      <ClipboardPlugin {...props} onNotice={setNotice} />
      <LexicalTypeaheadMenuPlugin<Candidate>
        options={options}
        triggerFn={match}
        onQueryChange={query}
        onClose={() => setTrigger(null)}
        onSelectOption={(option, node, close): void => selectCandidate({ editor, composingUntil, current, option, node, close })}
        menuRenderFn={(anchor, { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex }): ReactElement => (
          <CandidateMenu
            anchor={anchor}
            listId={listId}
            trigger={trigger}
            choices={choices}
            options={options}
            querying={querying}
            selectedIndex={selectedIndex}
            disabled={!!props.disabled}
            selectOptionAndCleanUp={selectOptionAndCleanUp}
            setHighlightedIndex={setHighlightedIndex}
            onDismiss={dismissMenu}
          />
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
