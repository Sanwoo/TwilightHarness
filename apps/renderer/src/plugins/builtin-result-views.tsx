import type { ReactElement } from 'react'

export const JsonCard = ({ value }: { value: unknown }): ReactElement => <pre className="max-h-80 overflow-auto text-sm break-words whitespace-pre-wrap">{JSON.stringify(value, null, 2)}</pre>
