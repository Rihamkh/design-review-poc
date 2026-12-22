import { cp, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fetcher = path.join(projectRoot, 'scripts', 'fetch-figma-images.mjs')
const generatedImages = path.join(projectRoot, 'public', 'figma')

function fail(message) {
  throw new Error(message)
}

function safePullRequestNumber(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail('Invalid pull request number in preview manifest.')
  return value
}

function within(parent, candidate) {
  const relative = path.relative(parent, candidate)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function assertSafeTree(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name)
    const info = await lstat(entryPath)
    if (info.isSymbolicLink()) fail(`Generated snapshot contains a symlink: ${entry.name}`)
    if (info.isDirectory()) await assertSafeTree(entryPath)
    else if (!info.isFile()) fail(`Generated snapshot has an unsupported file: ${entry.name}`)
  }
}

async function main() {
  const [previewRootArgument, snapshotRootArgument] = process.argv.slice(2)
  const runnerTemp = path.resolve(process.env.RUNNER_TEMP || '')
  const previewRoot = path.resolve(previewRootArgument || '')
  const snapshotRoot = path.resolve(snapshotRootArgument || '')
  if (!within(runnerTemp, previewRoot) || !within(runnerTemp, snapshotRoot)) {
    fail('PR preview and snapshot directories must be under RUNNER_TEMP.')
  }

  const builds = JSON.parse(await readFile(path.join(previewRoot, 'builds.json'), 'utf8'))
  if (!Array.isArray(builds)) fail('Collected PR build list is invalid.')
  await rm(snapshotRoot, { recursive: true, force: true })
  await mkdir(snapshotRoot, { recursive: true })
  await rm(generatedImages, { recursive: true, force: true })
  const publishable = []

  for (const build of builds) {
    const number = safePullRequestNumber(build.pullRequest)
    const componentRoot = path.join(previewRoot, `pr-${number}`, 'components')
    const outputDirectory = path.resolve(snapshotRoot, `pr-${number}`)
    if (!within(snapshotRoot, outputDirectory)) fail('Snapshot output escapes RUNNER_TEMP.')
    await mkdir(outputDirectory, { recursive: true })
    if (!Array.isArray(build.changedComponents)) {
      fail(`Validated build for PR #${number} is missing its changed-component list.`)
    }
    if (build.changedComponents.length === 0) {
      const componentInfo = await lstat(componentRoot).catch(() => undefined)
      if (componentInfo && (!componentInfo.isDirectory() || componentInfo.isSymbolicLink())) {
        fail(`PR #${number} has an unsafe empty component metadata path.`)
      }
      if (componentInfo) {
        const entries = (await readdir(componentRoot)).filter((entry) => entry !== '.keep')
        if (entries.length > 0) fail(`PR #${number} has metadata despite an empty changed-component list.`)
      }
      console.log(`PR #${number} changes no components; skipping Figma snapshot fetch.`)
      publishable.push(build)
      continue
    }
    const componentInfo = await lstat(componentRoot).catch(() => undefined)
    if (!componentInfo?.isDirectory() || componentInfo.isSymbolicLink()) {
      fail(`PR #${number} is missing metadata for its changed components.`)
    }
    await rm(generatedImages, { recursive: true, force: true })

    try {
      execFileSync(process.execPath, [fetcher], {
        stdio: 'inherit',
        env: { ...process.env, FIGMA_COMPONENTS_ROOT: componentRoot },
      })
      const imageInfo = await lstat(generatedImages).catch(() => undefined)
      if (imageInfo) {
        if (!imageInfo.isDirectory() || imageInfo.isSymbolicLink()) {
          fail('Figma downloader produced an unsafe image directory.')
        }
        await assertSafeTree(generatedImages)
        for (const entry of await readdir(generatedImages)) {
          await cp(path.join(generatedImages, entry), path.join(outputDirectory, entry), {
            recursive: true,
            force: true,
          })
        }
      }
      publishable.push(build)
    } catch {
      console.error(`Figma snapshot export failed for PR #${number}; keeping its previous preview.`)
    } finally {
      await rm(generatedImages, { recursive: true, force: true })
    }
  }

  await writeFile(path.join(previewRoot, 'publish-builds.json'), JSON.stringify(publishable))
  console.log(`Fetched snapshots for ${publishable.length} current PR preview build(s).`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
