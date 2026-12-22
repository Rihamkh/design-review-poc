import { useState } from 'react'
import ComponentReview from './review/ComponentReview'
import Sidebar from './review/Sidebar'
import { registry } from './review/registry'
import type { RegistryEntry } from './review/registry'
import './App.css'

const changedComponentIds = (() => {
  const serializedIds = import.meta.env.VITE_REVIEW_COMPONENTS
  if (serializedIds === undefined) return undefined

  try {
    const ids: unknown = JSON.parse(serializedIds)
    if (Array.isArray(ids) && ids.every((id) => typeof id === 'string')) {
      return new Set(ids)
    }
  } catch {
    return new Set<string>()
  }
  return new Set<string>()
})()

function renderEntry(entry: RegistryEntry | undefined, isPrPreview: boolean) {
  if (!entry) {
    if (isPrPreview) {
      return (
        <>
          <h2 className="review-title">No changed components</h2>
          <p>This pull request does not change any components under src/components.</p>
        </>
      )
    }
    return (
      <>
        <h2 className="review-title">No components yet</h2>
        <p>Add a component folder to src/components to start reviewing.</p>
      </>
    )
  }

  if (entry.status === 'invalid') {
    return (
      <>
        <h2 className="review-title">{entry.name}</h2>
        <div className="review-issue">
          <p className="review-issue__title">This component can’t be previewed</p>
          <ul>
            {entry.errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        </div>
      </>
    )
  }

  return <ComponentReview key={entry.id} entry={entry} />
}

export default function App() {
  const [selectedId, setSelectedId] = useState<string>()
  const entries = changedComponentIds
    ? registry.filter((entry) => changedComponentIds.has(entry.id))
    : registry
  const selected =
    entries.find((entry) => entry.id === selectedId) ?? entries[0]

  return (
    <div className="review-app">
      <a className="review-skip-link" href="#main">
        Skip to main content
      </a>
      <header className="review-header">
        <h1>Design System Review</h1>
      </header>
      <Sidebar
        entries={entries}
        selectedId={selected?.id}
        onSelect={setSelectedId}
      />
      <main id="main" className="review-main" tabIndex={-1}>
        {renderEntry(selected, changedComponentIds !== undefined)}
      </main>
    </div>
  )
}
