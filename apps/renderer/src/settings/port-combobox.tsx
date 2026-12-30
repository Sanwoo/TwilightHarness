/** Port combobox built from shadcn Popover + Command; text input rules are validated with Zod. */
import { Check, ChevronDown } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { Button } from '@workspace/ui/components/button'
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@workspace/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@workspace/ui/components/popover'
import { DEFAULT_AUTOMATION_API_PORT } from '@workspace/shared/shell'
import { validatePortInput } from './port-input.ts'

const presetPorts = [DEFAULT_AUTOMATION_API_PORT, 3000, 8080, 8787] as const

export const PortCombobox = ({
  id,
  value,
  savedPort,
  disabled,
  invalid,
  validationId,
  onValueChange,
}: {
  id: string
  value: string
  savedPort: number | undefined
  disabled: boolean
  invalid: boolean
  validationId: string | undefined
  onValueChange: (value: string) => void
}): ReactElement => {
  const [open, setOpen] = useState(false)
  const validation = validatePortInput(value)
  const options = [...new Set<number>([...presetPorts, ...(savedPort === undefined ? [] : [savedPort])])].sort((a, b) => a - b)
  const customValue = validation.valid && !options.includes(validation.value) ? validation.value : null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-label={`端口 ${value.trim() || '未填写'}`}
          aria-expanded={open}
          aria-invalid={invalid}
          aria-describedby={validationId}
          disabled={disabled}
          className="settings-port-trigger"
        >
          <span>{value}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="settings-port-popover w-56 p-0">
        <Command shouldFilter={false}>
          <CommandInput
            autoFocus
            aria-label="搜索端口"
            inputMode="numeric"
            placeholder="输入端口…"
            value={value}
            onFocus={(event): void => {
              event.currentTarget.select()
            }}
            onValueChange={onValueChange}
            onKeyDown={(event): void => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                setOpen(false)
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                if (validation.valid) setOpen(false)
              }
            }}
          />
          <CommandList>
            <CommandGroup>
              {customValue !== null ? (
                <CommandItem
                  value={`custom-${customValue}`}
                  onSelect={(): void => {
                    onValueChange(String(customValue))
                    setOpen(false)
                  }}
                >
                  <Check aria-hidden="true" className="opacity-0" />
                  使用 {customValue}
                </CommandItem>
              ) : null}
              {options.map((port) => (
                <CommandItem
                  key={port}
                  value={String(port)}
                  onSelect={(): void => {
                    onValueChange(String(port))
                    setOpen(false)
                  }}
                >
                  <Check aria-hidden="true" className={value.trim() === String(port) ? 'opacity-100' : 'opacity-0'} />
                  {port}
                  {port === DEFAULT_AUTOMATION_API_PORT ? <span className="text-muted-foreground ml-auto text-xs">默认</span> : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
