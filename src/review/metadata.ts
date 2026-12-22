export type PreviewProps = Record<string, unknown>

export interface PreviewVariant {
  id: string
  name: string
  props: PreviewProps
}

/**
 * Shape of a component's preview.json. Unknown fields are ignored, so Figma
 * details can be added to the files first and to these types when needed.
 */
export interface PreviewMetadata {
  name: string
  variants: PreviewVariant[]
}

export type MetadataResult =
  | { ok: true; metadata: PreviewMetadata }
  | { ok: false; errors: string[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

export function parseMetadata(source: string): MetadataResult {
  let data: unknown
  try {
    data = JSON.parse(source)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, errors: [`preview.json is not valid JSON: ${reason}`] }
  }

  if (!isRecord(data)) {
    return { ok: false, errors: ['preview.json must contain an object.'] }
  }

  const errors: string[] = []
  const variants: PreviewVariant[] = []
  const seenIds = new Set<string>()
  const name = isNonEmptyString(data.name) ? data.name : ''

  if (!name) errors.push('"name" must be a non-empty string.')

  if (!Array.isArray(data.variants) || data.variants.length === 0) {
    errors.push('"variants" must be a non-empty array.')
  } else {
    data.variants.forEach((variant: unknown, index) => {
      const path = `variants[${index}]`
      if (!isRecord(variant)) {
        errors.push(`"${path}" must be an object.`)
        return
      }

      const { id, name: variantName, props } = variant
      if (!isNonEmptyString(id)) {
        errors.push(`"${path}.id" must be a non-empty string.`)
      } else if (seenIds.has(id)) {
        errors.push(`"${path}.id" duplicates the ID "${id}".`)
      } else {
        seenIds.add(id)
      }
      if (!isNonEmptyString(variantName)) {
        errors.push(`"${path}.name" must be a non-empty string.`)
      }
      if (!isRecord(props)) {
        errors.push(`"${path}.props" must be an object.`)
      }

      if (isNonEmptyString(id) && isNonEmptyString(variantName) && isRecord(props)) {
        variants.push({ id, name: variantName, props })
      }
    })
  }

  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, metadata: { name, variants } }
}
