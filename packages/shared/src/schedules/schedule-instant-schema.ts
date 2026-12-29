import { Type } from 'typebox'

export const ScheduleInstantSchema = Type.String({ pattern: '^(?!0000)\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$' })

export const canonicalScheduleInstant = (text: string): boolean => {
  const epoch = Date.parse(text)
  return Number.isFinite(epoch) && new Date(epoch).toISOString() === text
}
