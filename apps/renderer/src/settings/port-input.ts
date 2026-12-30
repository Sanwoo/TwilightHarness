import { z } from 'zod'

const PORT_ERROR_MESSAGE = '端口必须为 1024-65535 的整数。'
const portInputSchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d*$/, PORT_ERROR_MESSAGE)
  .transform(Number)
  .pipe(z.number().int().min(1024).max(65535))

export const validatePortInput = (value: string): { valid: true; value: number } | { valid: false; message: string } => {
  const result = portInputSchema.safeParse(value)
  return result.success ? { valid: true, value: result.data } : { valid: false, message: PORT_ERROR_MESSAGE }
}
