import { execFileSync } from 'node:child_process'
import { appendFile, cp, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const validator = path.join(projectRoot, 'scripts', 'validate-pr-preview.mjs')
const figmaValidator = path.join(projectRoot, 'scripts', 'fetch-figma-images.mjs')

function fail(message) {
  throw new Error(message)
}

function safePullRequestNumber(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail('GitHub returned an invalid pull request number.')
  return value
}

function within(parent, candidate) {
  const relative = path.relative(parent, candidate)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function getJson(url, token) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
  })
  if (!response.ok) throw new Error(`GitHub API request failed with HTTP ${response.status}.`)
  return { body: await response.json(), link: response.headers.get('link') }
}

async function listAll(url, token, property) {
  const results = []
  let nextUrl = url
  while (nextUrl) {
    const { body, link } = await getJson(nextUrl, token)
    const items = Array.isArray(body) ? body : body[property]
    if (!Array.isArray(items)) fail('GitHub API returned an unexpected list response.')
    results.push(...items)
    nextUrl = link?.match(/<([^>]+)>;\s*rel="next"/)?.[1]
  }
  return results
}

function runGhDownload(runId, repository, artifactName, destination, token) {
  try {
    execFileSync(
      'gh',
      ['run', 'download', String(runId), '--repo', repository, '--name', artifactName, '--dir', destination],
      { stdio: 'ignore', env: { ...process.env, GH_TOKEN: token, GH_REPO: repository } },
    )
  } catch {
    fail(`Could not download the validated preview artifact for run ${runId}.`)
  }
}

async function main() {
  const [outputArgument] = process.argv.slice(2)
  const repository = process.env.GITHUB_REPOSITORY
  const token = process.env.GH_TOKEN
  const runnerTemp = path.resolve(process.env.RUNNER_TEMP || '')
  const outputRoot = path.resolve(outputArgument || '')
  if (!/^[^/]+\/[^/]+$/.test(repository ?? '')) fail('GITHUB_REPOSITORY is invalid.')
  if (!token) fail('GH_TOKEN is required to read completed preview artifacts.')
  if (!runnerTemp || !within(runnerTemp, outputRoot)) {
    fail('Preview artifacts must be collected under RUNNER_TEMP.')
  }

  const [workflows, pulls] = await Promise.all([
    listAll(`https://api.github.com/repos/${repository}/actions/workflows?per_page=100`, token, 'workflows'),
    listAll(`https://api.github.com/repos/${repository}/pulls?state=open&base=main&per_page=100`, token),
  ])
  const buildWorkflow = workflows.find(
    (workflow) => workflow.path === '.github/workflows/pr-preview-build.yml' && workflow.state === 'active',
  )
  if (!buildWorkflow) fail('The PR preview build workflow was not found on the default branch.')

  const runs = await listAll(
    `https://api.github.com/repos/${repository}/actions/workflows/${buildWorkflow.id}/runs?event=pull_request&status=success&per_page=100`,
    token,
    'workflow_runs',
  )
  const activePulls = pulls
    .filter((pr) => pr.state === 'open' && pr.base.ref === 'main')
    .filter((pr) => pr.user.login.toLowerCase() === 'rihamkh')
    .filter((pr) => pr.head.repo?.full_name.toLowerCase() === repository.toLowerCase())
  const artifactPrefixByPull = new Map(
    activePulls.map((pr) => [pr.number, `pr-preview-${pr.number}-${pr.head.sha}-`]),
  )
  const matchingArtifacts = new Map()
  const currentNumber = Number(process.env.CURRENT_PR_NUMBER)
  const currentPull = activePulls.find(
    (pr) => pr.number === currentNumber && pr.head.sha === process.env.CURRENT_PR_SHA,
  )
  const currentArtifactRoot = process.env.CURRENT_PR_ARTIFACT_ROOT
  if (currentPull && currentArtifactRoot) {
    const resolvedCurrentRoot = path.resolve(currentArtifactRoot)
    if (!within(runnerTemp, resolvedCurrentRoot)) fail('Current PR artifact must be under RUNNER_TEMP.')
    matchingArtifacts.set(currentPull.number, {
      runId: Number(process.env.GITHUB_RUN_ID),
      runAttempt: Number(process.env.GITHUB_RUN_ATTEMPT),
      artifactName: process.env.CURRENT_PR_ARTIFACT_NAME,
      preloadedRoot: resolvedCurrentRoot,
    })
  }

  for (const run of runs) {
    if (matchingArtifacts.size === activePulls.length) break
    const { body: artifacts } = await getJson(
      `https://api.github.com/repos/${repository}/actions/runs/${run.id}/artifacts?per_page=100`,
      token,
    )
    for (const artifact of artifacts.artifacts ?? []) {
      if (artifact.expired) continue
      for (const [number, prefix] of artifactPrefixByPull) {
        if (!matchingArtifacts.has(number) && artifact.name.startsWith(prefix)) {
          matchingArtifacts.set(number, {
            runId: run.id,
            runAttempt: run.run_attempt,
            artifactName: artifact.name,
          })
        }
      }
    }
  }

  const builds = activePulls.flatMap((pr) => {
    const match = matchingArtifacts.get(pr.number)
    if (!match) return []
    return [{
      pullRequest: safePullRequestNumber(pr.number),
      headSha: pr.head.sha,
      runId: match.runId,
      runAttempt: match.runAttempt,
      artifactName: match.artifactName,
      basePath: `/${repository.split('/')[1]}/pr-${pr.number}/`,
      ...(match.preloadedRoot ? { preloadedRoot: match.preloadedRoot } : {}),
    }]
  })

  await rm(outputRoot, { recursive: true, force: true })
  await mkdir(outputRoot, { recursive: true })
  const validationEnv = { ...process.env, GITHUB_REPOSITORY: repository }
  delete validationEnv.GH_TOKEN
  delete validationEnv.FIGMA_TOKEN
  const validatedBuilds = []

  for (const build of builds) {
    const previewDirectory = path.resolve(outputRoot, `pr-${build.pullRequest}`)
    if (!within(outputRoot, previewDirectory)) fail('Resolved PR artifact path escapes RUNNER_TEMP.')
    await mkdir(previewDirectory, { recursive: true })
    try {
      if (build.preloadedRoot) {
        const preloadedInfo = await lstat(build.preloadedRoot)
        if (!preloadedInfo.isDirectory() || preloadedInfo.isSymbolicLink()) {
          fail('Current PR artifact directory is unsafe.')
        }
        for (const entry of await readdir(build.preloadedRoot)) {
          await cp(path.join(build.preloadedRoot, entry), path.join(previewDirectory, entry), {
            recursive: true,
          })
        }
      } else {
        runGhDownload(build.runId, repository, build.artifactName, previewDirectory, token)
      }

      const rootInfo = await lstat(previewDirectory)
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) fail('Downloaded PR artifact directory is unsafe.')
      execFileSync(process.execPath, [validator, previewDirectory, String(build.pullRequest), build.headSha], {
        stdio: 'inherit',
        env: validationEnv,
      })
      const manifest = JSON.parse(await readFile(path.join(previewDirectory, 'manifest.json'), 'utf8'))
      if (manifest.changedComponents.length === 0) {
        console.log(`PR #${build.pullRequest} changes no components; skipping Figma metadata validation.`)
      } else {
        execFileSync(process.execPath, [figmaValidator, '--validate-only'], {
          stdio: 'inherit',
          env: { ...validationEnv, FIGMA_COMPONENTS_ROOT: path.join(previewDirectory, 'components') },
        })
      }
      validatedBuilds.push({
        ...build,
        changedComponents: manifest.changedComponents,
        basePath: `/${repository.split('/')[1]}/pr-${build.pullRequest}/`,
      })
    } catch {
      console.error(`Skipping PR #${build.pullRequest}: its build artifact could not be downloaded or validated.`)
      await rm(previewDirectory, { recursive: true, force: true })
    }
  }

  await writeFile(path.join(outputRoot, 'active-prs.json'), JSON.stringify(activePulls.map(({ number }) => number)))
  await writeFile(path.join(outputRoot, 'builds.json'), JSON.stringify(validatedBuilds))
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `active_prs=${JSON.stringify(activePulls.map(({ number }) => number))}\n`)
  }
  console.log(`Collected ${validatedBuilds.length} validated current PR preview build(s).`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
