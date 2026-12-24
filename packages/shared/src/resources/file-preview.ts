import { Type, type Static } from 'typebox'
import { exact } from '../common/identity.js'

export const previewLimits = { fileBytes: 32 * 1024 * 1024, spreadsheetBytes: 16 * 1024 * 1024, cells: 250000, assetBytes: 4 * 1024 * 1024, assets: 64 } as const
export const PreviewFormatSchema = Type.Enum(['auto', 'text', 'code', 'markdown', 'html', 'spreadsheet'])
export type PreviewFormat = Static<typeof PreviewFormatSchema>
export const previewLanguage = (name: string): string => {
  const extension = name.split('.').at(-1)?.toLowerCase() ?? ''
  return (
    (
      {
        ts: 'typescript',
        tsx: 'typescript',
        js: 'javascript',
        jsx: 'javascript',
        mjs: 'javascript',
        cjs: 'javascript',
        py: 'python',
        sh: 'bash',
        yml: 'yaml',
        md: 'markdown',
        htm: 'html',
        cs: 'csharp',
        rs: 'rust',
        kt: 'kotlin',
      } as Record<string, string>
    )[extension] ?? extension
  )
}
export const previewExtensions = {
  image: /\.(png|jpe?g|webp|gif|svg)$/iu,
  html: /\.html?$/iu,
  pdf: /\.pdf$/iu,
  office: /\.(docx?|pptx?|xlsx?)$/iu,
  spreadsheet: /\.xlsx?$/iu,
  delimited: /\.(csv|tsv)$/iu,
  binary: /\.(zip|7z|rar|gz|tar|exe|dll|dylib|so|bin|db|sqlite|mp[34]|mov|wav|ogg|woff2?|ttf|otf|psd|xlsb|xlsm|ods|odt|rtf)$/iu,
} as const
export const filePreviewFormats = (name: string): PreviewFormat[] => {
  if (/\.(md|markdown)$/iu.test(name)) return ['markdown', 'text', 'code']
  if (previewExtensions.html.test(name)) return ['html', 'code', 'text']
  if (previewExtensions.delimited.test(name)) return ['spreadsheet', 'text', 'code']
  if ([previewExtensions.image, previewExtensions.pdf, previewExtensions.office, previewExtensions.binary].some((pattern) => pattern.test(name))) return ['auto']
  return /\.(txt|log)$/iu.test(name) ? ['text', 'code'] : ['code', 'text']
}

/** Decode a relative URL without giving it filesystem or network authority. */
export const previewRelativePath = (reference: string): string | null => {
  try {
    const path = decodeURIComponent(reference.split(/[?#]/u)[0] ?? '')
    return path && !/^(?:[a-z][a-z\d+.-]*:|[/\\])/iu.test(path) && !/[\\:\p{Cc}]/u.test(path) ? path : null
  } catch {
    return null
  }
}

/** Catalog matching only; main still reauthorizes the selected identity on every read. */
export const previewLinkedPath = (source: string, reference: string): string | null => {
  const path = previewRelativePath(reference)
  if (!path) return null
  const parts = source.replaceAll('\\', '/').split('/').slice(0, -1)
  path.split('/').forEach((part): void => {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  })
  return parts.join('/')
}

export const PreviewFontSchema = Type.Object(
  {
    family: Type.String({ maxLength: 256 }),
    size: Type.Number({ minimum: 1, maximum: 4096 }),
    color: Type.String({ pattern: '^#[a-fA-F0-9]{6}$' }),
    bold: Type.Boolean(),
    italic: Type.Boolean(),
    underline: Type.Boolean(),
    strike: Type.Boolean(),
  },
  exact,
)
export const PreviewCellStyleSchema = Type.Object(
  {
    font: PreviewFontSchema,
    fill: Type.String({ pattern: '^#[a-fA-F0-9]{6}$' }),
    borders: Type.Object({ top: Type.String({ maxLength: 64 }), right: Type.String({ maxLength: 64 }), bottom: Type.String({ maxLength: 64 }), left: Type.String({ maxLength: 64 }) }, exact),
    horizontal: Type.Enum(['general', 'left', 'center', 'right', 'justify']),
    vertical: Type.Enum(['top', 'middle', 'bottom']),
    wrap: Type.Boolean(),
    numberFormat: Type.String({ maxLength: 1024 }),
  },
  exact,
)
const dimension = Type.Object({ size: Type.Number({ minimum: 0, maximum: 100000 }), hidden: Type.Boolean() }, exact)
export const SpreadsheetPreviewSchema = Type.Object(
  {
    sheets: Type.Array(
      Type.Object(
        {
          name: Type.String({ maxLength: 256 }),
          state: Type.Enum(['visible', 'hidden', 'veryHidden']),
          rows: Type.Array(dimension, { maxItems: previewLimits.cells }),
          columns: Type.Array(dimension, { maxItems: 16384 }),
          freeze: Type.Object({ rows: Type.Integer({ minimum: 0 }), columns: Type.Integer({ minimum: 0 }) }, exact),
          merges: Type.Array(
            Type.Object({ row: Type.Integer({ minimum: 0 }), column: Type.Integer({ minimum: 0 }), rows: Type.Integer({ minimum: 1 }), columns: Type.Integer({ minimum: 1 }) }, exact),
            { maxItems: previewLimits.cells },
          ),
          cells: Type.Array(
            Type.Object(
              {
                row: Type.Integer({ minimum: 0 }),
                column: Type.Integer({ minimum: 0 }),
                text: Type.String({ maxLength: 65536 }),
                value: Type.Union([Type.String({ maxLength: 65536 }), Type.Number(), Type.Boolean(), Type.Null()]),
                formula: Type.Optional(Type.String({ maxLength: 65536 })),
                cached: Type.Boolean(),
                style: Type.Integer({ minimum: 0 }),
                runs: Type.Optional(Type.Array(Type.Object({ text: Type.String({ maxLength: 65536 }), font: PreviewFontSchema }, exact), { maxItems: 32768 })),
              },
              exact,
            ),
            { maxItems: previewLimits.cells },
          ),
        },
        exact,
      ),
      { maxItems: 256 },
    ),
    styles: Type.Array(PreviewCellStyleSchema, { minItems: 1, maxItems: 65536 }),
    formulas: Type.Integer({ minimum: 0 }),
    missingResults: Type.Integer({ minimum: 0 }),
    notices: Type.Array(Type.String({ maxLength: 256 }), { maxItems: 32 }),
  },
  exact,
)
export type SpreadsheetPreview = Static<typeof SpreadsheetPreviewSchema>
export type PreviewCellStyle = Static<typeof PreviewCellStyleSchema>

export const HtmlPreviewAssetSchema = Type.Object({ reference: Type.String({ minLength: 1, maxLength: 4096 }), kind: Type.Enum(['script', 'stylesheet']) }, exact)
export type HtmlPreviewAsset = Static<typeof HtmlPreviewAssetSchema>
export const PreviewLocationSchema = Type.Object({ url: Type.String({ pattern: '^twilight-preview://[a-f0-9-]+/document\\.(?:html|pdf)$' }) }, exact)
