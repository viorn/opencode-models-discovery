import type { ModelEnricher } from '../../core/model-enrichment'
import { createModelLimits } from '../../core/model-types'

const SUPPORTED_MODALITIES = new Set(['text', 'audio', 'image', 'video', 'pdf'])

/**
 * Reasoning effort levels verified to work with the LocalAI Jinja templates on
 * the reference server. The capabilities listing does not advertise which
 * levels a model accepts, so this list is the default and can be overridden
 * per provider via `modelsDiscovery.reasoningEfforts`.
 */
export const DEFAULT_LOCALAI_REASONING_EFFORTS = ['low', 'high', 'xhigh'] as const

/** Keeps only non-empty trimmed strings, de-duplicated, in config order. */
export function normalizeReasoningEfforts(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined

  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const effort = item.trim()
    if (effort.length === 0 || result.includes(effort)) continue
    result.push(effort)
  }

  return result.length > 0 ? result : undefined
}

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

export function createLocalAIEnricher(
  data: unknown,
  options?: { readonly reasoningEfforts?: readonly string[] },
): ModelEnricher {
  const index = buildIndex(data)
  const reasoningEfforts = normalizeReasoningEfforts(options?.reasoningEfforts) ?? DEFAULT_LOCALAI_REASONING_EFFORTS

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
              // LocalAI validates `reasoning_effort` inside the model's Jinja
              // template and rejects values the template does not accept
              // (including `none` and `off` with HTTP 500). The verified levels
              // are configurable, and the only way to turn thinking off is
              // `chat_template_kwargs.enable_thinking: false`. LocalAI streams
              // thinking in the `reasoning` message field.
              variants: {
                off: { body: { chat_template_kwargs: { enable_thinking: false } } },
                ...Object.fromEntries(reasoningEfforts.map(effort => [effort, { reasoningEffort: effort }])),
              },
              compatibility: { reasoningField: 'reasoning' },
            }
          : {}),
      }
    },
  }
}