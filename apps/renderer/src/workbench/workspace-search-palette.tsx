/**
 * Module: renderer/workbench/workspace-search-palette
 * Responsibility: modal Command-based search palette across sessions and projects from the sidebar.
 * Boundary: presentational keyboard selection and filtering; directory queries and navigation stay in workspace-sidebar-state.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { Command } from '@workspace/ui/components/command'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { buildPaletteRows, paletteRowValue, paletteSummary, type PaletteRow, type SearchScope } from './workspace-search-palette-model.ts'
import { PaletteFooter, PaletteResults, PaletteScopes, PaletteSearchField } from './workspace-search-palette-view.tsx'
import type { SessionSidebarController } from './workspace-sidebar-state.ts'

const usePaletteAccessibilitySync = ({
  active,
  activeValue,
  needle,
  scope,
  rowCount,
  inputRef,
  listRef,
}: {
  active: number
  activeValue: string
  needle: string
  scope: SearchScope
  rowCount: number
  inputRef: RefObject<HTMLInputElement | null>
  listRef: RefObject<HTMLDivElement | null>
}): void => {
  useEffect(() => {
    if (active < 0) return
    listRef.current?.querySelector<HTMLElement>(`[data-search-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, activeValue, needle, rowCount, scope, listRef])
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    const list = listRef.current
    if (!list || active < 0) {
      input.setAttribute('aria-expanded', 'false')
      input.removeAttribute('aria-controls')
      input.removeAttribute('aria-activedescendant')
      return
    }
    input.setAttribute('aria-expanded', 'true')
    input.setAttribute('aria-controls', list.id)
    const option = list.querySelector<HTMLElement>(`[data-search-index="${active}"]`)
    if (option?.id) input.setAttribute('aria-activedescendant', option.id)
    else input.removeAttribute('aria-activedescendant')
  }, [active, activeValue, needle, rowCount, scope, inputRef, listRef])
}

const activatePaletteRow = (controller: SessionSidebarController, row: PaletteRow): void => {
  if (row.kind === 'session') {
    controller.openEntry(row.entry, row.entry.projectId)
    return
  }
  controller.setExpanded((saved) => ({ ...saved, [row.projectId]: true }))
  controller.setQuery('')
  controller.setSearchOpen(false)
  controller.showWorkspace()
}

const useSearchPaletteState = (controller: SessionSidebarController, inputRef: RefObject<HTMLInputElement | null>) => {
  const [scope, setScope] = useState<SearchScope>('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const { sessionRows, projectRows, rows } = buildPaletteRows(controller, scope)
  const active = rows.length ? Math.min(activeIndex, rows.length - 1) : -1
  const activeRow = active >= 0 ? rows[active] : undefined
  const activeValue = activeRow ? paletteRowValue(activeRow) : ''
  usePaletteAccessibilitySync({ active, activeValue, needle: controller.needle, scope, rowCount: rows.length, inputRef, listRef })
  const setQuery = (query: string): void => {
    controller.setQuery(query)
    setActiveIndex(0)
  }
  const setPaletteScope = (next: SearchScope): void => {
    setScope(next)
    setActiveIndex(0)
    inputRef.current?.focus({ preventScroll: true })
  }
  const activate = (row: PaletteRow): void => activatePaletteRow(controller, row)
  const handleValueChange = (value: string): void => {
    const index = rows.findIndex((row): boolean => paletteRowValue(row) === value)
    if (index >= 0) setActiveIndex(index)
  }
  return {
    activeValue,
    listRef,
    projectRows,
    rows,
    sessionRows,
    setPaletteScope,
    setQuery,
    handleValueChange,
    activate,
    scope,
  }
}

const SearchPaletteBody = ({ controller, inputRef }: { controller: SessionSidebarController; inputRef: RefObject<HTMLInputElement | null> }): ReactElement => {
  const palette = useSearchPaletteState(controller, inputRef)
  return (
    <Command shouldFilter={false} loop vimBindings={false} value={palette.activeValue} onValueChange={palette.handleValueChange} className="search-palette-command">
      <div className="search-palette-head">
        <PaletteSearchField inputRef={inputRef} query={controller.query} onQuery={palette.setQuery} expanded={palette.rows.length > 0} />
        <PaletteScopes scope={palette.scope} onScope={palette.setPaletteScope} />
      </div>
      {controller.needle && controller.search.error ? (
        <p role="alert" className="search-palette-notice">
          正文搜索未完成，请修改查询重试。
        </p>
      ) : null}
      <PaletteResults
        sessionRows={palette.sessionRows}
        projectRows={palette.projectRows}
        query={controller.needle}
        busy={!!controller.needle && controller.search.busy}
        listRef={palette.listRef}
        onActivate={palette.activate}
      />
      <PaletteFooter summary={paletteSummary(controller, palette.rows.length)} />
    </Command>
  )
}

const SearchPaletteDialog = ({ controller }: { controller: SessionSidebarController }): ReactElement => {
  const dialogReturnFocus = useDialogReturnFocus()
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <DialogContent
      showCloseButton={false}
      className="session-search-dialog"
      onOpenAutoFocus={(event): void => {
        dialogReturnFocus.onOpenAutoFocus()
        event.preventDefault()
        inputRef.current?.focus({ preventScroll: true })
      }}
      onCloseAutoFocus={dialogReturnFocus.onCloseAutoFocus}
    >
      <DialogHeader className="sr-only">
        <DialogTitle>搜索会话</DialogTitle>
        <DialogDescription>搜索会话、项目和正文，并使用上下键选择结果</DialogDescription>
      </DialogHeader>
      <SearchPaletteBody controller={controller} inputRef={inputRef} />
    </DialogContent>
  )
}

/** Open the session/project search palette from the sidebar command. */
export const WorkspaceSearchPalette = ({ controller }: { controller: SessionSidebarController }): ReactElement => {
  const { searchOpen, setSearchOpen, setQuery } = controller
  useEffect(() => {
    const handleShortcut = (event: globalThis.KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLocaleLowerCase() !== 'k') return
      event.preventDefault()
      if (searchOpen) {
        setQuery('')
        setSearchOpen(false)
      } else {
        setSearchOpen(true)
      }
    }
    window.addEventListener('keydown', handleShortcut)
    return (): void => window.removeEventListener('keydown', handleShortcut)
  }, [searchOpen, setQuery, setSearchOpen])
  const handleOpenChange = (next: boolean): void => {
    if (!next) setQuery('')
    setSearchOpen(next)
  }
  return (
    <Dialog open={searchOpen} onOpenChange={handleOpenChange}>
      {searchOpen ? <SearchPaletteDialog controller={controller} /> : null}
    </Dialog>
  )
}
