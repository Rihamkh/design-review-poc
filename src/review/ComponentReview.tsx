import { Suspense, useState } from 'react'
import PreviewErrorBoundary from './PreviewErrorBoundary'
import type { ReadyEntry } from './registry'

interface ComponentReviewProps {
  entry: ReadyEntry
}

export default function ComponentReview({ entry }: ComponentReviewProps) {
  const { Component, metadata } = entry
  const [variantId, setVariantId] = useState(metadata.variants[0].id)
  // Fall back to the first variant if the selected one was removed by an edit.
  const variant =
    metadata.variants.find(({ id }) => id === variantId) ?? metadata.variants[0]

  return (
    <>
      <h2 className="review-title">{entry.name}</h2>

      <fieldset className="review-variants">
        <legend>Variant</legend>
        <div className="review-variants__options">
          {metadata.variants.map(({ id, name }) => (
            <label key={id} className="review-variants__option">
              <input
                type="radio"
                name="variant"
                value={id}
                checked={id === variant.id}
                onChange={() => setVariantId(id)}
              />
              {name}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="review-panels">
        <section className="review-panel" aria-labelledby="figma-heading">
          <h3 id="figma-heading" className="review-panel__title">
            Figma Design
          </h3>
          <div className="review-panel__canvas review-panel__canvas--empty">
            <p>Figma snapshot not connected yet</p>
          </div>
        </section>

        <section className="review-panel" aria-labelledby="rendered-heading">
          <h3 id="rendered-heading" className="review-panel__title">
            Rendered Component
          </h3>
          <div className="review-panel__canvas">
            {/* The key clears errors and component state between variants. */}
            <PreviewErrorBoundary key={variant.id}>
              <Suspense fallback={<p>Loading component…</p>}>
                <Component {...variant.props} />
              </Suspense>
            </PreviewErrorBoundary>
          </div>
        </section>
      </div>
    </>
  )
}
