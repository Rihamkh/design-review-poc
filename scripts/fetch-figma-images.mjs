import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const componentsRoot = path.resolve(
  process.env.FIGMA_COMPONENTS_ROOT || path.join(projectRoot, 'src', 'components'),
)
const outputRoot = path.resolve(projectRoot, 'public', 'figma')
const figmaApi = 'https://api.figma.com/v1/images'

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safePathSegment(value, label) {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) ||
    value === '.' ||
    value === '..'
  ) {
    throw new Error(`${label} must be a safe path segment.`)
  }
  return value
}

function getOutputPath(componentName, variantId) {
  const safeComponentName = safePathSegment(componentName, 'Component folder name')
  const safeVariantId = safePathSegment(variantId, 'Variant ID')
  const outputPath = path.resolve(
    outputRoot,
    safeComponentName,
    `${safeVariantId}.png`,
  )

  if (!outputPath.startsWith(`${outputRoot}${path.sep}`)) {
    throw new Error('Resolved snapshot path is outside public/figma.')
  }
  return outputPath
}

async function findPreviewFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await findPreviewFiles(entryPath)))
    } else if (entry.isFile() && entry.name === 'preview.json') {
      files.push(entryPath)
    }
  }

  return files.sort()
}

async function getFigmaVariants(previewPath) {
  let metadata
  try {
    metadata = JSON.parse(await readFile(previewPath, 'utf8'))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`${path.relative(projectRoot, previewPath)} is invalid JSON: ${reason}`)
  }

  if (!isRecord(metadata)) {
    throw new Error(`${path.relative(projectRoot, previewPath)} must contain an object.`)
  }

  const variants = Array.isArray(metadata.variants) ? metadata.variants : []
  const hasNodeMetadata = variants.some(
    (variant) => isRecord(variant) && variant.figmaNodeId !== undefined,
  )
  const hasFigmaMetadata =
    metadata.figmaFileKey !== undefined ||
    metadata.figmaVersionId !== undefined ||
    hasNodeMetadata

  if (!hasFigmaMetadata) return []

  const metadataPath = path.relative(projectRoot, previewPath)
  const { figmaFileKey, figmaVersionId } = metadata
  if (
    typeof figmaFileKey !== 'string' ||
    figmaFileKey.trim() === '' ||
    !/^[A-Za-z0-9_-]+$/.test(figmaFileKey)
  ) {
    throw new Error(`${metadataPath}: figmaFileKey must be a valid non-empty file key.`)
  }
  if (
    figmaVersionId !== undefined &&
    (typeof figmaVersionId !== 'string' || figmaVersionId.trim() === '')
  ) {
    throw new Error(`${metadataPath}: figmaVersionId must be a non-empty string.`)
  }
  if (!Array.isArray(metadata.variants) || metadata.variants.length === 0) {
    throw new Error(`${metadataPath}: variants must be a non-empty array.`)
  }

  const componentName = path.basename(path.dirname(previewPath))
  const mappedVariants = []
  const seenVariantIds = new Set()

  for (const [index, variant] of metadata.variants.entries()) {
    if (!isRecord(variant)) {
      throw new Error(`${metadataPath}: variants[${index}] must be an object.`)
    }
    if (
      typeof variant.id !== 'string' ||
      variant.id.trim() === '' ||
      seenVariantIds.has(variant.id)
    ) {
      throw new Error(`${metadataPath}: variants[${index}].id must be unique and non-empty.`)
    }
    seenVariantIds.add(variant.id)

    if (variant.figmaNodeId === undefined) continue
    if (
      typeof variant.figmaNodeId !== 'string' ||
      variant.figmaNodeId.trim() === '' ||
      !/^[A-Za-z0-9:_-]+$/.test(variant.figmaNodeId)
    ) {
      throw new Error(`${metadataPath}: variants[${index}].figmaNodeId is invalid.`)
    }

    mappedVariants.push({
      componentName,
      variantId: variant.id,
      nodeId: variant.figmaNodeId,
      outputPath: getOutputPath(componentName, variant.id),
    })
  }

  if (mappedVariants.length === 0) {
    throw new Error(`${metadataPath}: no variants have a figmaNodeId.`)
  }

  return mappedVariants.map((variant) => ({
    ...variant,
    fileKey: figmaFileKey,
    versionId: figmaVersionId,
  }))
}

function groupRequests(variants) {
  const groups = new Map()
  const outputPaths = new Set()

  for (const variant of variants) {
    if (outputPaths.has(variant.outputPath)) {
      throw new Error(`Multiple variants target ${path.relative(projectRoot, variant.outputPath)}.`)
    }
    outputPaths.add(variant.outputPath)

    const key = JSON.stringify([variant.fileKey, variant.versionId ?? null])
    const group = groups.get(key) ?? {
      fileKey: variant.fileKey,
      versionId: variant.versionId,
      variants: [],
    }
    group.variants.push(variant)
    groups.set(key, group)
  }

  return [...groups.values()]
}

async function requestImageExports(group, token) {
  const url = new URL(`${figmaApi}/${encodeURIComponent(group.fileKey)}`)
  url.searchParams.set(
    'ids',
    [...new Set(group.variants.map(({ nodeId }) => nodeId))].join(','),
  )
  url.searchParams.set('format', 'png')
  url.searchParams.set('scale', '1')
  if (group.versionId) url.searchParams.set('version', group.versionId)

  let response
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      response = await fetch(url, {
        headers: { 'X-Figma-Token': token, Accept: 'application/json' },
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`Figma image export request failed: ${reason}`)
    }

    if (response.status !== 429 || attempt === 3) break
    const retryAfter = Number(response.headers.get('retry-after'))
    const delay = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 30_000)
      : attempt * 1000
    await new Promise((resolve) => setTimeout(resolve, delay))
  }

  if (response.status === 401 || response.status === 403) {
    throw new Error('Figma authentication failed. Check FIGMA_TOKEN and its access to the design file.')
  }
  if (response.status === 429) {
    throw new Error('Figma rate limit exceeded after three attempts. Retry the workflow later.')
  }
  if (response.status === 404) {
    throw new Error(`Figma file ${group.fileKey} was not found or is not accessible to the token.`)
  }
  if (!response.ok) {
    throw new Error(`Figma image export failed with HTTP ${response.status}.`)
  }

  let result
  try {
    result = await response.json()
  } catch {
    throw new Error('Figma image export returned invalid JSON.')
  }
  if (!isRecord(result)) {
    throw new Error('Figma image export returned an invalid response.')
  }
  if (result.err) {
    throw new Error(`Figma image export failed: ${String(result.err)}`)
  }
  if (!isRecord(result.images)) {
    throw new Error('Figma image export response did not contain an images map.')
  }
  return result.images
}

async function downloadImage(imageUrl, outputPath, nodeId) {
  let parsedUrl
  try {
    parsedUrl = new URL(imageUrl)
  } catch {
    throw new Error(`Figma returned an invalid image URL for node ${nodeId}.`)
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error(`Figma returned a non-HTTPS image URL for node ${nodeId}.`)
  }

  let response
  try {
    response = await fetch(parsedUrl)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Image download failed for Figma node ${nodeId}: ${reason}`)
  }
  if (!response.ok) {
    throw new Error(`Image download failed for Figma node ${nodeId} with HTTP ${response.status}.`)
  }

  const contentType = response.headers.get('content-type')
  if (contentType && !contentType.toLowerCase().startsWith('image/')) {
    throw new Error(`Figma node ${nodeId} did not return an image.`)
  }
  const image = Buffer.from(await response.arrayBuffer())
  if (image.length === 0) {
    throw new Error(`Figma returned an empty image for node ${nodeId}.`)
  }
  if (!image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error(`Figma returned an invalid PNG image for node ${nodeId}.`)
  }

  await mkdir(path.dirname(outputPath), { recursive: true })
  await writeFile(outputPath, image)
}

async function main() {
  let previewFiles
  try {
    previewFiles = await findPreviewFiles(componentsRoot)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not discover component metadata: ${reason}`)
  }

  const variants = []
  for (const previewPath of previewFiles) {
    variants.push(...(await getFigmaVariants(previewPath)))
  }
  if (variants.length === 0) {
    console.log('No Figma metadata found; skipping snapshot download.')
    return
  }

  const groups = groupRequests(variants)
  if (process.argv.includes('--validate-only')) {
    console.log(`Validated ${variants.length} Figma snapshot mapping(s).`)
    return
  }

  const token = process.env.FIGMA_TOKEN
  if (!token?.trim()) {
    throw new Error('FIGMA_TOKEN is required to download configured Figma snapshots.')
  }

  for (const group of groups) {
    const images = await requestImageExports(group, token)
    for (const variant of group.variants) {
      const imageUrl = images[variant.nodeId]
      if (typeof imageUrl !== 'string' || imageUrl === '') {
        throw new Error(`Figma returned no image for node ${variant.nodeId}.`)
      }
      await downloadImage(imageUrl, variant.outputPath, variant.nodeId)
      console.log(`Fetched ${variant.componentName}/${variant.variantId}.png`)
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
