import { lstat, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

const [artifactArgument, pullRequestArgument, headShaArgument] = process.argv.slice(2)
const cleanupOnly = process.argv.includes('--cleanup')

function fail(message) {
  throw new Error(message)
}

function safePullRequestNumber(value) {
  if (!/^[1-9]\d*$/.test(value ?? '')) fail('Invalid pull request number.')
  const number = Number(value)
  if (!Number.isSafeInteger(number)) fail('Pull request number is out of range.')
  return number
}

async function validateTree(directory, relative = '.') {
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === '..' || entry.name === '.') {
      fail(`Unsafe artifact path: ${path.join(relative, entry.name)}`)
    }
    const entryPath = path.join(directory, entry.name)
    const entryRelative = path.join(relative, entry.name)
    const details = await lstat(entryPath)
    if (details.isSymbolicLink()) fail(`Symlinks are not allowed in the PR artifact: ${entryRelative}`)
    if (details.isDirectory()) {
      await validateTree(entryPath, entryRelative)
    } else if (!details.isFile()) {
      fail(`Unsupported file type in the PR artifact: ${entryRelative}`)
    }
    if (/^\.env(?:\.|$)/i.test(entry.name) && entry.name !== '.env.example') {
      fail(`Environment files are not allowed in the PR artifact: ${entryRelative}`)
    }
  }
}

async function main() {
  const pullRequest = safePullRequestNumber(pullRequestArgument)
  if (!/^[a-f0-9]{40}$/i.test(headShaArgument ?? '')) fail('Invalid PR head commit SHA.')
  const artifactRoot = path.resolve(artifactArgument ?? '')
  const rootInfo = await lstat(artifactRoot).catch(() => undefined)
  if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) {
    fail('The downloaded PR artifact root is missing or unsafe.')
  }
  await validateTree(artifactRoot)

  const manifest = JSON.parse(await readFile(path.join(artifactRoot, 'manifest.json'), 'utf8'))
  if (
    cleanupOnly &&
    manifest.operation === 'cleanup' &&
    manifest.pullRequest === pullRequest &&
    manifest.headSha === headShaArgument &&
    (await readdir(artifactRoot)).length === 1
  ) {
    console.log(`Validated cleanup artifact for PR #${pullRequest}.`)
    return
  }

  const repositoryName = process.env.GITHUB_REPOSITORY?.split('/')[1]
  const expectedBasePath = repositoryName
    ? `/${repositoryName}/pr-${pullRequest}/`
    : undefined
  if (
    manifest.operation !== 'preview' ||
    manifest.pullRequest !== pullRequest ||
    manifest.headSha !== headShaArgument ||
    manifest.basePath !== expectedBasePath
  ) {
    fail('The PR preview manifest does not match the validated PR revision.')
  }
  if (
    !Array.isArray(manifest.changedComponents) ||
    manifest.changedComponents.some(
      (component) =>
        typeof component !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(component),
    ) ||
    new Set(manifest.changedComponents).size !== manifest.changedComponents.length
  ) {
    fail('The changed component list is missing or invalid.')
  }

  const siteRoot = path.join(artifactRoot, 'site')
  const siteInfo = await lstat(siteRoot).catch(() => undefined)
  if (!siteInfo?.isDirectory() || siteInfo.isSymbolicLink()) fail('PR site artifact is missing.')
  const indexPath = path.join(siteRoot, 'index.html')
  const indexInfo = await lstat(indexPath).catch(() => undefined)
  if (!indexInfo?.isFile() || indexInfo.isSymbolicLink()) fail('PR site index.html is missing or unsafe.')
  const indexHtml = await readFile(indexPath, 'utf8')
  if (!indexHtml.includes(manifest.basePath)) {
    fail('The built PR site does not use the base path recorded in its manifest.')
  }

  const componentsRoot = path.join(artifactRoot, 'components')
  const componentsInfo = await lstat(componentsRoot).catch(() => undefined)
  if (!componentsInfo && manifest.changedComponents.length > 0) {
    fail('PR component metadata directory is missing.')
  }
  if (componentsInfo) {
    if (!componentsInfo.isDirectory() || componentsInfo.isSymbolicLink()) {
      fail('PR component metadata path is not a safe directory.')
    }
    const changedComponents = new Set(manifest.changedComponents)
    for (const entry of await readdir(componentsRoot, { withFileTypes: true })) {
      if (entry.name === '.keep') continue
      if (!entry.isDirectory() || !changedComponents.has(entry.name)) {
        fail(`PR metadata contains an unlisted or invalid component directory: ${entry.name}`)
      }
      const metadataPath = path.join(componentsRoot, entry.name, 'preview.json')
      const metadataInfo = await lstat(metadataPath).catch(() => undefined)
      if (!metadataInfo?.isFile() || metadataInfo.isSymbolicLink()) {
        fail(`PR component metadata is missing or unsafe: ${entry.name}/preview.json`)
      }
    }
  }
  console.log(`Validated preview artifact for PR #${pullRequest} at ${headShaArgument}.`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
