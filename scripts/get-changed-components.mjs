import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

function fail(message) {
  throw new Error(message)
}

const baseSha = process.env.PR_BASE_SHA
const headSha = process.env.PR_HEAD_SHA
if (!/^[a-f0-9]{40}$/i.test(baseSha ?? '') || !/^[a-f0-9]{40}$/i.test(headSha ?? '')) {
  fail('PR base and head SHAs must be full commit IDs.')
}

const checkedOutHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
if (checkedOutHead !== headSha) fail('The checkout does not match the PR head SHA.')

const changedPaths = execFileSync(
  'git',
  ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=ACDMRTUXB', baseSha, headSha, '--', 'src/components/'],
  { encoding: 'utf8' },
).split('\0').filter(Boolean)

const componentIds = new Set()
for (const changedPath of changedPaths) {
  const match = /^src\/components\/([^/]+)\//.exec(changedPath)
  if (!match) continue
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(match[1])) {
    fail(`Unsafe component directory name in diff: ${match[1]}`)
  }
  componentIds.add(match[1])
}

const ids = [...componentIds].sort()
const serialized = JSON.stringify(ids)
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `components=${serialized}\n`)
}
if (process.env.GITHUB_ENV) {
  appendFileSync(process.env.GITHUB_ENV, `VITE_REVIEW_COMPONENTS=${serialized}\n`)
}
console.log(`Detected ${ids.length} changed component(s) between the PR base and head.`)
