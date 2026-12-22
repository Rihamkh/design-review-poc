import { useState } from 'react'
import type { RegistryEntry } from './registry'

interface SidebarProps {
  entries: RegistryEntry[]
  selectedId: string | undefined
  onSelect: (id: string) => void
}

export default function Sidebar({ entries, selectedId, onSelect }: SidebarProps) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const matches = entries.filter((entry) =>
    entry.name.toLowerCase().includes(term),
  )

  return (
    <aside className="review-sidebar" aria-label="Component browser">
      <label className="review-search__label" htmlFor="component-search">
        Search components
      </label>
      <input
        id="component-search"
        className="review-search__input"
        type="search"
        autoComplete="off"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <p className="review-sidebar__count" role="status">
        {matches.length === 0
          ? 'No components found'
          : `${matches.length} ${matches.length === 1 ? 'component' : 'components'}`}
      </p>

      <nav aria-label="Components">
        <ul className="review-nav">
          {matches.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                className="review-nav__item"
                aria-current={entry.id === selectedId ? 'true' : undefined}
                onClick={() => onSelect(entry.id)}
              >
                <span>{entry.name}</span>
                {entry.status === 'invalid' && (
                  <span className="review-nav__issue">Issue</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </aside>
  )
}
