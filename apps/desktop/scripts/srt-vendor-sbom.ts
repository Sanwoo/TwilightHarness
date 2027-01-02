import { readFileSync, writeFileSync } from 'node:fs'
import { isMainModule, srtVendorManifest, type SrtVendorComponent, type SrtVendorManifest } from './srt-vendor.ts'

type JsonRecord = Record<string, unknown>

interface CycloneDxDocument extends JsonRecord {
  bomFormat?: unknown
  components?: unknown
}

const markerName = 'twilight:srt-vendor'
const markerProperties = (kind: string): JsonRecord[] => [{ name: markerName, value: kind }]

const isManagedComponent = (component: unknown): boolean => {
  if (typeof component !== 'object' || component === null) return false
  const properties = (component as { properties?: unknown }).properties
  return Array.isArray(properties) && properties.some((property) => typeof property === 'object' && property !== null && (property as { name?: unknown }).name === markerName)
}

const componentKey = (component: unknown): string | undefined => {
  if (typeof component !== 'object' || component === null) return undefined
  const { name, version } = component as { name?: unknown; version?: unknown }
  return typeof name === 'string' && typeof version === 'string' ? `${name}@${version}` : undefined
}

const propertyValue = (component: unknown, name: string): unknown => {
  if (typeof component !== 'object' || component === null) return undefined
  const properties = (component as { properties?: unknown }).properties
  if (!Array.isArray(properties)) return undefined
  const match = properties.find((property) => typeof property === 'object' && property !== null && (property as { name?: unknown }).name === name)
  return typeof match === 'object' && match !== null ? (match as { value?: unknown }).value : undefined
}

const licenseChoice = (value: string): JsonRecord => (value === 'blessing' ? { license: { name: 'SQLite Blessing' } } : { expression: value })

const manifestComponent = (component: SrtVendorComponent, targetFiles: string): JsonRecord => ({
  type: 'library',
  'bom-ref': `srt-vendor:component:${component.target}:${component.name}@${component.version}`,
  name: component.name,
  version: component.version,
  licenses: [licenseChoice(component.license)],
  externalReferences: [{ type: 'website', url: component.source }],
  scope: component.role === 'runtime' ? 'required' : 'excluded',
  properties: [
    ...markerProperties('component'),
    { name: 'twilight:srt-vendor:target', value: component.target },
    { name: 'twilight:srt-vendor:role', value: component.role },
    component.role === 'runtime' ? { name: 'twilight:srt-vendor:embeddedIn', value: targetFiles } : { name: 'twilight:srt-vendor:buildInputFor', value: targetFiles },
    ...(component.copyright ? [{ name: 'twilight:srt-vendor:copyright', value: component.copyright }] : []),
    ...(component.description ? [{ name: 'twilight:srt-vendor:description', value: component.description }] : []),
  ],
})

/** Add srt vendor file hashes and embedded third-party components to a CycloneDX SBOM deterministically. */
export const augmentSrtVendorSbom = (input: unknown, manifest: SrtVendorManifest = srtVendorManifest): JsonRecord => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('SBOM must be a JSON object')
  const document = input as CycloneDxDocument
  if (document.bomFormat !== 'CycloneDX') throw new Error('SBOM must be CycloneDX JSON')
  if (document.components !== undefined && !Array.isArray(document.components)) throw new Error('SBOM components must be an array')
  const retained = ((document.components ?? []) as unknown[]).filter((component) => !isManagedComponent(component))
  const existingKeys = new Set(retained.map(componentKey).filter((key): key is string => key !== undefined))
  const added: JsonRecord[] = []
  if (!existingKeys.has(`${manifest.package.name}@${manifest.package.version}`)) {
    added.push({
      type: 'library',
      'bom-ref': `srt-vendor:package:${manifest.package.name}@${manifest.package.version}`,
      name: manifest.package.name,
      version: manifest.package.version,
      purl: `pkg:npm/%40anthropic-ai/sandbox-runtime@${manifest.package.version}`,
      licenses: [licenseChoice(manifest.package.license)],
      externalReferences: [
        { type: 'vcs', url: manifest.package.source },
        { type: 'distribution', url: manifest.package.tarball },
      ],
      properties: markerProperties('package'),
    })
  }
  for (const file of manifest.files) {
    added.push({
      type: 'file',
      'bom-ref': `srt-vendor:file:${file.path}`,
      name: file.path,
      version: manifest.package.version,
      hashes: [{ alg: 'SHA-256', content: file.sha256 }],
      properties: [...markerProperties('file'), { name: 'twilight:srt-vendor:target', value: file.target }, { name: 'twilight:srt-vendor:executable', value: String(file.executable) }],
    })
  }
  for (const component of manifest.components) {
    const targetFiles = manifest.files
      .filter((file) => file.target === component.target)
      .map((file) => file.path)
      .join(', ')
    added.push(manifestComponent(component, targetFiles))
  }
  return { ...document, components: [...retained, ...added] }
}

/** Verify that a CycloneDX SBOM contains the managed vendor file and component extensions for a manifest. */
export const assertSrtVendorSbomExtension = (input: unknown, manifest: SrtVendorManifest = srtVendorManifest): void => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('SBOM must be a JSON object')
  const document = input as CycloneDxDocument
  if (document.bomFormat !== 'CycloneDX' || !Array.isArray(document.components)) throw new Error('SBOM must be CycloneDX JSON with components')
  const managed = (document.components as unknown[]).filter(isManagedComponent)
  const files = managed.filter((component) => propertyValue(component, markerName) === 'file')
  const components = managed.filter((component) => propertyValue(component, markerName) === 'component')
  if (files.length !== manifest.files.length) throw new Error('SBOM srt vendor file components are incomplete')
  if (components.length !== manifest.components.length) throw new Error('SBOM srt vendor embedded components are incomplete')
  for (const file of manifest.files) {
    const match = files.find((component) => typeof component === 'object' && component !== null && (component as { name?: unknown }).name === file.path) as { hashes?: unknown } | undefined
    const hashes = match?.hashes
    if (
      !Array.isArray(hashes) ||
      !hashes.some((hash) => typeof hash === 'object' && hash !== null && (hash as { alg?: unknown; content?: unknown }).alg === 'SHA-256' && (hash as { content?: unknown }).content === file.sha256)
    ) {
      throw new Error(`SBOM srt vendor file digest is missing or incorrect: ${file.path}`)
    }
  }
  for (const component of manifest.components) {
    const match = components.find(
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { name?: unknown }).name === component.name &&
        (candidate as { version?: unknown }).version === component.version &&
        propertyValue(candidate, 'twilight:srt-vendor:target') === component.target &&
        propertyValue(candidate, 'twilight:srt-vendor:role') === component.role,
    ) as { scope?: unknown; properties?: unknown } | undefined
    if (!match) throw new Error(`SBOM srt vendor component is missing or incorrect: ${component.target}:${component.name}@${component.version}`)
    if (match.scope !== (component.role === 'runtime' ? 'required' : 'excluded')) throw new Error(`SBOM srt vendor component scope is incorrect: ${component.name}@${component.version}`)
    const embeddedIn = propertyValue(match, 'twilight:srt-vendor:embeddedIn')
    const buildInputFor = propertyValue(match, 'twilight:srt-vendor:buildInputFor')
    if (component.role === 'runtime' ? embeddedIn === undefined || buildInputFor !== undefined : buildInputFor === undefined || embeddedIn !== undefined) {
      throw new Error(`SBOM srt vendor component embedding metadata is incorrect: ${component.name}@${component.version}`)
    }
  }
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2)
  const check = args[0] === '--check'
  const target = check ? args[1] : args[0]
  if (!target) {
    console.error('Usage: node apps/desktop/scripts/srt-vendor-sbom.ts [--check] <sbom.cdx.json>')
    process.exit(1)
  }
  const sbom = JSON.parse(readFileSync(target, 'utf8')) as unknown
  if (check) {
    assertSrtVendorSbomExtension(sbom)
    console.log(`Verified ${target} contains pinned srt vendor components`)
  } else {
    writeFileSync(target, `${JSON.stringify(augmentSrtVendorSbom(sbom), null, 2)}\n`)
    console.log(`Extended ${target} with srt vendor components`)
  }
}
