import { useState } from 'react'
import ComponentReview from './review/ComponentReview'
import Sidebar from './review/Sidebar'
import { registry } from './review/registry'
import type { RegistryEntry } from './review/registry'
import './App.css'

function renderEntry(entry: RegistryEntry | undefined) {
  if (!entry) {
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
  const selected =
    registry.find((entry) => entry.id === selectedId) ?? registry[0]

  return (
    <div className="review-app">
      <a className="review-skip-link" href="#main">
        Skip to main content
      </a>
      <header className="review-header">
        <h1>Design System Review</h1>
      </header>
      <Sidebar
        entries={registry}
        selectedId={selected?.id}
        onSelect={setSelectedId}
      />
      <main id="main" className="review-main" tabIndex={-1}>
        {renderEntry(selected)}
      </main>
    </div>
  )
}
