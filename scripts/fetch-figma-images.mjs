import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const componentsRoot = path.resolve(
  process.env.FIGMA_COMPONENTS_ROOT || path.join(projectRoot, 'src', 'components'),
)
const outputRoot = path.resolve(projectRoot, 'public', 'figma')
const cacheRoot = process.env.FIGMA_CACHE_ROOT
  ? path.resolve(process.env.FIGMA_CACHE_ROOT)
  : undefined
const forceRefresh = ['1', 'true'].includes(process.env.FIGMA_REFRESH?.toLowerCase())
const figmaApi = 'https://api.figma.com/v1/images'
const exportSettings = { format: 'png', scale: 1 }
const requestTimeoutMs = 30_000
const maxRetryAfterMs = 30_000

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

function cacheIdentity(variant) {
  return {
    fileKey: variant.fileKey,
    nodeId: variant.nodeId,
    versionId: variant.versionId ?? null,
    ...exportSettings,
  }
}

function cachePaths(variant) {
  const identity = cacheIdentity(variant)
  const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  return {
    image: path.join(cacheRoot, `${key}.png`),
    metadata: path.join(cacheRoot, `${key}.json`),
    identity,
  }
}

function isPng(image) {
  return image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
}

async function restoreCachedImage(variant) {
  if (!cacheRoot || forceRefresh) return false
  const paths = cachePaths(variant)
  let image
  let metadata
  try {
    const [imageInfo, metadataInfo] = await Promise.all([
      lstat(paths.image),
      lstat(paths.metadata),
    ])
    if (!imageInfo.isFile() || imageInfo.isSymbolicLink() || !metadataInfo.isFile() || metadataInfo.isSymbolicLink()) {
      return false
    }
    ;[image, metadata] = await Promise.all([
      readFile(paths.image),
      readFile(paths.metadata, 'utf8').then(JSON.parse),
    ])
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    if (error instanceof SyntaxError) return false
    throw error
  }

  if (
    !isRecord(metadata) ||
    !isRecord(metadata.identity) ||
    JSON.stringify(metadata.identity) !== JSON.stringify(paths.identity) ||
    metadata.sha256 !== createHash('sha256').update(image).digest('hex') ||
    !isPng(image)
  ) {
    return false
  }

  await mkdir(path.dirname(variant.outputPath), { recursive: true })
  await copyFile(paths.image, variant.outputPath)
  return true
}

async function saveCachedImage(variant, image) {
  if (!cacheRoot) return
  const paths = cachePaths(variant)
  await mkdir(cacheRoot, { recursive: true })
  const suffix = `${process.pid}.tmp`
  const imageTemp = `${paths.image}.${suffix}`
  const metadataTemp = `${paths.metadata}.${suffix}`
  try {
    await writeFile(imageTemp, image)
    await writeFile(metadataTemp, JSON.stringify({
      identity: paths.identity,
      sha256: createHash('sha256').update(image).digest('hex'),
    }))
    await rename(imageTemp, paths.image)
    await rename(metadataTemp, paths.metadata)
  } finally {
    await Promise.all([
      rm(imageTemp, { force: true }),
      rm(metadataTemp, { force: true }),
    ])
  }
}

function retryDelay(response, attempt) {
  const retryAfter = response.headers.get('retry-after')?.trim()
  let delay
  if (retryAfter) {
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds) && seconds >= 0) {
      delay = seconds * 1000
    } else {
      const retryAt = Date.parse(retryAfter)
      if (Number.isFinite(retryAt)) delay = Math.max(0, retryAt - Date.now())
    }
  }
  delay ??= attempt * 1000
  if (delay > maxRetryAfterMs) {
    throw new Error(
      `Figma requested Retry-After of ${Math.ceil(delay / 1000)} seconds, exceeding the 30-second limit; stopping instead of retrying early.`,
    )
  }
  return delay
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
    console.info(`Figma API request ${attempt}/3: ${group.variants.length} node(s), file ${group.fileKey}.`)
    try {
      response = await fetch(url, {
        headers: { 'X-Figma-Token': token, Accept: 'application/json' },
        signal: AbortSignal.timeout(requestTimeoutMs),
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`Figma image export request failed: ${reason}`)
    }

    if (response.status !== 429) break
    const delay = retryDelay(response, attempt)
    console.warn(`Figma API returned HTTP 429; Retry-After delay is ${delay}ms.`)
    if (attempt === 3) break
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

async function downloadImage(imageUrl, variant) {
  let parsedUrl
  try {
    parsedUrl = new URL(imageUrl)
  } catch {
    throw new Error(`Figma returned an invalid image URL for node ${variant.nodeId}.`)
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error(`Figma returned a non-HTTPS image URL for node ${variant.nodeId}.`)
  }

  let response
  try {
    response = await fetch(parsedUrl, { signal: AbortSignal.timeout(requestTimeoutMs) })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Image download failed for Figma node ${variant.nodeId}: ${reason}`)
  }
  if (!response.ok) {
    throw new Error(`Image download failed for Figma node ${variant.nodeId} with HTTP ${response.status}.`)
  }

  const contentType = response.headers.get('content-type')
  if (contentType && !contentType.toLowerCase().startsWith('image/')) {
    throw new Error(`Figma node ${variant.nodeId} did not return an image.`)
  }
  const image = Buffer.from(await response.arrayBuffer())
  if (image.length === 0) {
    throw new Error(`Figma returned an empty image for node ${variant.nodeId}.`)
  }
  if (!isPng(image)) {
    throw new Error(`Figma returned an invalid PNG image for node ${variant.nodeId}.`)
  }

  await mkdir(path.dirname(variant.outputPath), { recursive: true })
  await writeFile(variant.outputPath, image)
  await saveCachedImage(variant, image)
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

  for (const group of groups) {
    const missing = []
    for (const variant of group.variants) {
      if (await restoreCachedImage(variant)) {
        console.info(`Figma cache hit: ${variant.componentName}/${variant.variantId}.png`)
      } else {
        console.info(`Figma cache miss: ${variant.componentName}/${variant.variantId}.png`)
        missing.push(variant)
      }
    }
    if (missing.length === 0) continue
    if (!token?.trim()) {
      throw new Error('FIGMA_TOKEN is required to download uncached Figma snapshots.')
    }

    const images = await requestImageExports({ ...group, variants: missing }, token)
    for (const variant of missing) {
      const imageUrl = images[variant.nodeId]
      if (typeof imageUrl !== 'string' || imageUrl === '') {
        throw new Error(`Figma returned no image for node ${variant.nodeId}.`)
      }
      await downloadImage(imageUrl, variant)
      console.log(`Fetched ${variant.componentName}/${variant.variantId}.png`)
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
