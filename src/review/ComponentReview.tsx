import { Suspense, useState } from 'react'
import PreviewErrorBoundary from './PreviewErrorBoundary'
import type { ReadyEntry } from './registry'

interface ComponentReviewProps {
  entry: ReadyEntry
}

export default function ComponentReview({ entry }: ComponentReviewProps) {
  const { Component, metadata } = entry
  const [variantId, setVariantId] = useState(metadata.variants[0].id)
  const [snapshotRetry, setSnapshotRetry] = useState(0)
  const [unavailableSnapshot, setUnavailableSnapshot] = useState<string>()
  // Fall back to the first variant if the selected one was removed by an edit.
  const variant =
    metadata.variants.find(({ id }) => id === variantId) ?? metadata.variants[0]
  const figmaSnapshotPath =
    metadata.figmaFileKey && variant.figmaNodeId
      ? `${import.meta.env.BASE_URL}figma/${encodeURIComponent(entry.id)}/${encodeURIComponent(variant.id)}.png`
      : undefined
  const figmaSnapshotSrc = figmaSnapshotPath
    ? `${figmaSnapshotPath}${snapshotRetry > 0 ? `?retry=${snapshotRetry}` : ''}`
    : undefined
  const figmaUrl =
    metadata.figmaFileKey && variant.figmaNodeId
      ? `https://www.figma.com/design/${encodeURIComponent(metadata.figmaFileKey)}?${new URLSearchParams({
          'node-id': variant.figmaNodeId.replace(':', '-'),
          ...(metadata.figmaVersionId
            ? { 'version-id': metadata.figmaVersionId }
            : {}),
        })}`
      : undefined
  const retryFigmaSnapshot = () => {
    setUnavailableSnapshot(undefined)
    setSnapshotRetry((retry) => retry + 1)
  }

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
                onChange={() => {
                  setVariantId(id)
                  if (unavailableSnapshot) retryFigmaSnapshot()
                }}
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
            {figmaUrl && (
              <a href={figmaUrl} target="_blank" rel="noreferrer">
                Open in Figma
              </a>
            )}
          </h3>
          <div
            className={`review-panel__canvas${!figmaSnapshotSrc || unavailableSnapshot === figmaSnapshotSrc ? ' review-panel__canvas--empty' : ''}`}
          >
            {!metadata.figmaFileKey ? (
              <p>Figma snapshot not connected yet</p>
            ) : !figmaSnapshotSrc ? (
              <p>No Figma node is mapped to this variant.</p>
            ) : unavailableSnapshot === figmaSnapshotSrc ? (
              <>
                <p role="status">
                  Figma snapshot unavailable. The latest deployment may not include this export.
                </p>
                <button
                  className="review-snapshot-retry"
                  type="button"
                  onClick={retryFigmaSnapshot}
                >
                  Retry snapshot
                </button>
              </>
            ) : (
              <img
                className="review-panel__snapshot"
                src={figmaSnapshotSrc}
                alt={`${entry.name} ${variant.name} Figma design`}
                onError={() => setUnavailableSnapshot(figmaSnapshotSrc)}
              />
            )}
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
