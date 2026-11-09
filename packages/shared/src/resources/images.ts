import { Type, type Static } from 'typebox'

export const ImageMediaTypeSchema = Type.Enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
export type ImageMediaType = Static<typeof ImageMediaTypeSchema>
export const imageAdmissionLimits = { fileBytes: 50 * 1024 * 1024, messageBytes: 200 * 1024 * 1024, count: 20, pixels: 64_000_000, dimension: 65_535 } as const
export const imageNormalization = { maxPixels: 2048 * 2048, maxDimension: 8192, maxBytes: 4 * 1024 * 1024 } as const
const imageExtensions: Readonly<Record<string, ImageMediaType>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
export const imageMediaTypeForName = (name: string): ImageMediaType | undefined => imageExtensions[/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '']
export const ImagePolicySchema = Type.Object(
  {
    maxPixels: Type.Integer({ minimum: 1, maximum: 64_000_000 }),
    maxDimension: Type.Integer({ minimum: 1, maximum: 65_535 }),
    maxBytes: Type.Integer({ minimum: 1, maximum: 50 * 1024 * 1024, description: 'Encoded-byte target; retain the smallest quality-ladder output when none fits.' }),
  },
  { additionalProperties: false },
)
export type ImagePolicy = Static<typeof ImagePolicySchema>

/** Apply the pixel budget before the long-edge cap, preserving extreme aspect ratios. */
export const imageDimensions = (width: number, height: number, policy: ImagePolicy): { width: number; height: number } => {
  const scale = Math.min(1, Math.sqrt(policy.maxPixels / (width * height)))
  const w = Math.max(1, Math.floor(width * scale))
  const h = Math.max(1, Math.floor(height * scale))
  const edge = Math.min(1, policy.maxDimension / Math.max(w, h))
  return { width: Math.max(1, Math.floor(w * edge)), height: Math.max(1, Math.floor(h * edge)) }
}

/** Match long-edge encoder rounding while keeping requests within the hard pixel and edge limits. */
export const requestImageDimensions = (width: number, height: number, policy: ImagePolicy): { width: number; height: number } => {
  const longEdge = Math.max(width, height)
  const shortEdge = Math.min(width, height)
  const scale = Math.min(1, Math.sqrt(policy.maxPixels / (width * height)))
  let long = Math.max(1, Math.min(policy.maxDimension, Math.floor(longEdge * scale)))
  let short = Math.max(1, Math.round((long * shortEdge) / longEdge))
  while (long * short > policy.maxPixels && long > 1) {
    long -= 1
    short = Math.max(1, Math.round((long * shortEdge) / longEdge))
  }
  return width >= height ? { width: long, height: short } : { width: short, height: long }
}
