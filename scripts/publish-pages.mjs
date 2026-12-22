import { cp, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

function fail(message) {
  throw new Error(message)
}

function resolveDirectory(value, label) {
  if (!value) fail(`${label} is required.`)
  return path.resolve(value)
}

function safePullRequestNumber(value) {
  if (!/^[1-9]\d*$/.test(value ?? '')) fail('Invalid pull request number.')
  const number = Number(value)
  if (!Number.isSafeInteger(number)) fail('Pull request number is out of range.')
  return number
}

function parseActivePullRequests(value) {
  let numbers
  try {
    numbers = JSON.parse(value ?? '[]')
  } catch {
    fail('Active pull request list is invalid JSON.')
  }
  if (!Array.isArray(numbers)) fail('Active pull request list must be an array.')
  return new Set(numbers.map((number) => safePullRequestNumber(String(number))))
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate)
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)
}

async function assertPlainTree(directory, relative = '.') {
  const info = await lstat(directory).catch(() => undefined)
  if (!info?.isDirectory() || info.isSymbolicLink()) {
    fail(`Expected a safe directory at ${directory}.`)
  }

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === '.' || entry.name === '..' || entry.name === '.git') {
      fail(`Unsafe published path: ${path.join(relative, entry.name)}`)
    }
    const entryPath = path.join(directory, entry.name)
    const entryRelative = path.join(relative, entry.name)
    const entryInfo = await lstat(entryPath)
    if (entryInfo.isSymbolicLink()) fail(`Symlinks cannot be published: ${entryRelative}`)
    if (entryInfo.isDirectory()) {
      await assertPlainTree(entryPath, entryRelative)
    } else if (!entryInfo.isFile()) {
      fail(`Unsupported published file type: ${entryRelative}`)
    }
    if (/^\.env(?:\.|$)/i.test(entry.name) && entry.name !== '.env.example') {
      fail(`Environment files cannot be published: ${entryRelative}`)
    }
  }
}

async function copyContents(source, destination) {
  await mkdir(destination, { recursive: true })
  for (const entry of await readdir(source)) {
    await cp(path.join(source, entry), path.join(destination, entry), {
      recursive: true,
      force: true,
    })
  }
}

async function prunePreviews(store, activePullRequests) {
  for (const entry of await readdir(store, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === '.figma-cache') continue
    const match = /^pr-(\d+)$/.exec(entry.name)
    const entryPath = path.join(store, entry.name)
    if (match && entry.isDirectory() && activePullRequests.has(Number(match[1]))) {
      await assertPlainTree(entryPath, entry.name)
      continue
    }
    await rm(entryPath, { recursive: true, force: true })
  }
}

async function pruneInactivePreviews(store, activePullRequests) {
  for (const entry of await readdir(store, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const match = /^pr-(\d+)$/.exec(entry.name)
    if (!match) continue
    const entryPath = path.join(store, entry.name)
    if (entry.isDirectory() && activePullRequests.has(Number(match[1]))) {
      await assertPlainTree(entryPath, entry.name)
    } else {
      await rm(entryPath, { recursive: true, force: true })
    }
  }
}

async function stageMain(source, store, activePullRequests) {
  await assertPlainTree(source)
  for (const entry of await readdir(source)) {
    if (/^pr-\d+$/.test(entry)) {
      fail(`Main build cannot contain reserved preview directory ${entry}.`)
    }
  }
  await prunePreviews(store, activePullRequests)
  await copyContents(source, store)
}

async function stagePreview({ pullRequest, source, figma, store, basePath, activePullRequests }) {
  await assertPlainTree(source)
  const expectedBase = /^\/([A-Za-z0-9._-]+)\/pr-(\d+)\/$/.exec(basePath ?? '')
  if (!expectedBase || Number(expectedBase[2]) !== pullRequest) {
    fail('Preview base path does not match the requested pull request directory.')
  }

  const indexPath = path.join(source, 'index.html')
  const indexInfo = await lstat(indexPath).catch(() => undefined)
  if (!indexInfo?.isFile() || indexInfo.isSymbolicLink()) fail('Preview index.html is missing or unsafe.')
  if (!(await readFile(indexPath, 'utf8')).includes(basePath)) {
    fail(`Preview build does not contain the expected base path ${basePath}.`)
  }

  activePullRequests.add(pullRequest)
  await pruneInactivePreviews(store, activePullRequests)
  const destination = path.resolve(store, `pr-${pullRequest}`)
  if (!isInside(store, destination)) fail('Preview output path escapes the Pages store.')
  await rm(destination, { recursive: true, force: true })
  await copyContents(source, destination)

  const destinationFigma = path.join(destination, 'figma')
  await rm(destinationFigma, { recursive: true, force: true })
  const figmaInfo = await lstat(figma).catch(() => undefined)
  if (figmaInfo) {
    await assertPlainTree(figma)
    await copyContents(figma, destinationFigma)
  }
}

async function createArtifact(store, output) {
  if (
    store === output ||
    isInside(store, output) ||
    isInside(output, store)
  ) {
    fail('Pages artifact output must be separate from the storage branch.')
  }
  await rm(output, { recursive: true, force: true })
  await mkdir(output, { recursive: true })
  for (const entry of await readdir(store)) {
    if (entry === '.git' || entry === '.figma-cache') continue
    await cp(path.join(store, entry), path.join(output, entry), {
      recursive: true,
      force: true,
    })
  }
  await writeFile(path.join(output, '.nojekyll'), '')
  await assertPlainTree(output)
  const indexInfo = await lstat(path.join(output, 'index.html')).catch(() => undefined)
  if (!indexInfo?.isFile()) fail('Complete Pages artifact is missing the main index.html.')
}

async function main() {
  const [mode, ...args] = process.argv.slice(2)
  let store
  let output
  let activePullRequests

  if (mode === 'main') {
    const [sourceArg, storeArg, outputArg, activeArg] = args
    const source = resolveDirectory(sourceArg, 'Main build directory')
    store = resolveDirectory(storeArg, 'Pages storage directory')
    output = resolveDirectory(outputArg, 'Pages artifact directory')
    activePullRequests = parseActivePullRequests(activeArg)
    await stageMain(source, store, activePullRequests)
  } else if (mode === 'preview') {
    const [numberArg, sourceArg, figmaArg, storeArg, outputArg, basePath, activeArg] = args
    const pullRequest = safePullRequestNumber(numberArg)
    const source = resolveDirectory(sourceArg, 'PR site directory')
    const figma = resolveDirectory(figmaArg, 'Figma snapshot directory')
    store = resolveDirectory(storeArg, 'Pages storage directory')
    output = resolveDirectory(outputArg, 'Pages artifact directory')
    activePullRequests = parseActivePullRequests(activeArg)
    await stagePreview({
      pullRequest,
      source,
      figma,
      store,
      basePath,
      activePullRequests,
    })
  } else if (mode === 'reconcile') {
    const [storeArg, outputArg, activeArg] = args
    store = resolveDirectory(storeArg, 'Pages storage directory')
    output = resolveDirectory(outputArg, 'Pages artifact directory')
    activePullRequests = parseActivePullRequests(activeArg)
    await pruneInactivePreviews(store, activePullRequests)
  } else if (mode === 'previews') {
    const [previewRootArg, snapshotRootArg, storeArg, outputArg, activeArg] = args
    const previewRoot = resolveDirectory(previewRootArg, 'Collected PR preview directory')
    const snapshotRoot = resolveDirectory(snapshotRootArg, 'Fetched snapshot directory')
    store = resolveDirectory(storeArg, 'Pages storage directory')
    output = resolveDirectory(outputArg, 'Pages artifact directory')
    activePullRequests = parseActivePullRequests(activeArg)
    const builds = JSON.parse(await readFile(path.join(previewRoot, 'publish-builds.json'), 'utf8'))
    if (!Array.isArray(builds)) fail('Publishable PR build list is invalid.')

    const repositoryName = process.env.GITHUB_REPOSITORY?.split('/')[1]
    if (!repositoryName) fail('GITHUB_REPOSITORY is required to validate PR base paths.')
    for (const build of builds) {
      const pullRequest = safePullRequestNumber(String(build.pullRequest))
      if (!/^[a-f0-9]{40}$/i.test(build.headSha ?? '')) fail('PR build has an invalid head SHA.')
      const previewDirectory = path.resolve(previewRoot, `pr-${pullRequest}`)
      const snapshotDirectory = path.resolve(snapshotRoot, `pr-${pullRequest}`)
      if (!isInside(previewRoot, previewDirectory) || !isInside(snapshotRoot, snapshotDirectory)) {
        fail('Resolved PR build path escapes its validated artifact root.')
      }
      const manifest = JSON.parse(await readFile(path.join(previewDirectory, 'manifest.json'), 'utf8'))
      const basePath = `/${repositoryName}/pr-${pullRequest}/`
      if (manifest.headSha !== build.headSha || manifest.basePath !== basePath) {
        fail(`PR #${pullRequest} manifest changed after validation.`)
      }
      await stagePreview({
        pullRequest,
        source: path.join(previewDirectory, 'site'),
        figma: snapshotDirectory,
        store,
        basePath,
        activePullRequests,
      })
    }
  } else {
    fail('Usage: publish-pages.mjs main|preview|previews|reconcile ...')
  }

  await createArtifact(store, output)
  console.log(`Assembled complete Pages artifact for ${mode} deployment.`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
