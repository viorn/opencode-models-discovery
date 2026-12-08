import type { ModelEnricher } from '../../core/model-enrichment'
import { createModelLimits } from '../../core/model-types'

const SUPPORTED_MODALITIES = new Set(['text', 'audio', 'image', 'video', 'pdf'])

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function modalities(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined

  const result = [...new Set(value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toLowerCase())
    .map((item) => item === 'speech' ? 'audio' : item)
    .filter((item) => SUPPORTED_MODALITIES.has(item)))]

  return result.length > 0 ? result : undefined
}

interface ModelFlags {
  readonly chat?: boolean
  readonly vision?: boolean
  readonly thinking?: boolean
}

/**
 * LocalAI reports flags as `["chat", "vision", "thinking"]` in
 * `/v1/models/capabilities`, while `/api/models/capabilities` uses the same
 * names behind a `FLAG_` prefix (`FLAG_CHAT`, `FLAG_VISION`, ...). Both shapes
 * are normalised to lowercase bare names here, so one mapping serves either
 * endpoint.
 */
function flagNames(value: unknown): Set<string> | undefined {
  if (!Array.isArray(value)) return undefined

  return new Set(value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toLowerCase())
    .map((item) => item.startsWith('flag_') ? item.slice('flag_'.length) : item)
    .filter((item) => item.length > 0))
}

function flags(value: unknown): ModelFlags {
  const names = flagNames(value)
  if (names) {
    return {
      chat: names.has('chat'),
      vision: names.has('vision'),
      thinking: names.has('thinking'),
    }
  }

  const source = record(value)
  if (!source) return {}
  return {
    ...(typeof source.chat === 'boolean' ? { chat: source.chat } : {}),
    ...(typeof source.vision === 'boolean' ? { vision: source.vision } : {}),
    ...(typeof source.thinking === 'boolean' ? { thinking: source.thinking } : {}),
  }
}

function buildIndex(data: unknown): Map<string, Record<string, unknown>> {
  const source = record(data)
  const entries = Array.isArray(source?.data) ? source.data : Array.isArray(data) ? data : []

  const result = new Map<string, Record<string, unknown>>()
  for (const entry of entries) {
    const value = record(entry)
    if (!value || typeof value.id !== 'string' || value.id.length === 0) continue
    result.set(value.id, value)
  }
  return result
}

export function createLocalAIEnricher(data: unknown): ModelEnricher {
  const index = buildIndex(data)

  return {
    enrich(model, context) {
      const entry = index.get(model.id)
      if (!entry) return {}

      // A disabled model answers 403 "model is disabled and cannot be loaded",
      // so it must not appear in the inventory at all.
      if (entry.disabled === true) return { skip: true }

      const modelFlags = flags(entry.capabilities)
      if (context.filterNonChat && modelFlags.chat === false) return { skip: true }

      const limit = createModelLimits(positive(entry.context_size))
      const input = modalities(entry.input_modalities) ?? (modelFlags.vision === true ? ['text', 'image'] : undefined)
      const output = modalities(entry.output_modalities)

      return {
        ...(limit ? { limit } : {}),
        ...(input || output
          ? {
              modalities: {
                ...(input ? { input } : {}),
                ...(output ? { output } : {}),
              },
            }
          : {}),
        ...(modelFlags.thinking === true
          ? {
              reasoning: true,
              // LocalAI's only reasoning control is on/off: `reasoning_effort:
              // "none"` (the sole variant) turns thinking off, the no-variant
              // default keeps it on. No effort levels are published, and it
              // streams thinking in the `reasoning` message field.
              variants: { none: { reasoningEffort: 'none' } },
              compatibility: { reasoningField: 'reasoning' },
            }
          : {}),
      }
    },
  }
}