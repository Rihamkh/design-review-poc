import { lazy } from 'react'
import type { ComponentType } from 'react'
import { parseMetadata } from './metadata'
import type { PreviewMetadata, PreviewProps } from './metadata'

export interface ReadyEntry {
  status: 'ready'
  /** Folder name, unique within src/components. */
  id: string
  name: string
  metadata: PreviewMetadata
  Component: ComponentType<PreviewProps>
}

export interface InvalidEntry {
  status: 'invalid'
  id: string
  name: string
  errors: string[]
}

export type RegistryEntry = ReadyEntry | InvalidEntry

type ComponentLoader = () => Promise<{ default?: unknown }>

// Lazy, so a component that throws on import cannot take down the whole app.
const componentLoaders = import.meta.glob<{ default?: unknown }>(
  '../components/*/*.tsx',
)

// Raw text, so malformed JSON becomes a reported error, not a build failure.
const metadataSources = import.meta.glob<string>(
  '../components/*/preview.json',
  { query: '?raw', import: 'default', eager: true },
)

function isComponent(value: unknown): value is ComponentType<PreviewProps> {
  return (
    typeof value === 'function' ||
    // memo() and similar wrappers return objects.
    (typeof value === 'object' && value !== null && '$$typeof' in value)
  )
}

function createLazyComponent(id: string, load: ComponentLoader) {
  return lazy(async () => {
    const { default: component } = await load()
    if (!isComponent(component)) {
      throw new Error(`${id}.tsx must default-export a React component.`)
    }
    return { default: component }
  })
}

function createEntry(id: string): RegistryEntry {
  const load = componentLoaders[`../components/${id}/${id}.tsx`]
  const source = metadataSources[`../components/${id}/preview.json`]
  const errors: string[] = []

  if (!load) errors.push(`Component file ${id}/${id}.tsx was not found.`)

  const result =
    source === undefined
      ? { ok: false as const, errors: [`${id}/preview.json was not found.`] }
      : parseMetadata(source)
  if (!result.ok) errors.push(...result.errors)

  if (!load || !result.ok) {
    const name = result.ok ? result.metadata.name : id
    return { status: 'invalid', id, name, errors }
  }

  return {
    status: 'ready',
    id,
    name: result.metadata.name,
    metadata: result.metadata,
    Component: createLazyComponent(id, load),
  }
}

const folderNames = new Set(
  [...Object.keys(componentLoaders), ...Object.keys(metadataSources)].map(
    (path) => path.split('/')[2],
  ),
)

export const registry: RegistryEntry[] = [...folderNames]
  .map(createEntry)
  .sort((a, b) => a.name.localeCompare(b.name))
