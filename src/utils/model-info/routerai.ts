import type { ModelEnricher } from '../../core/model-enrichment'
import { createModelLimits } from '../../core/model-types'

const SUPPORTED_MODALITIES = new Set(['text', 'audio', 'image', 'video', 'pdf'])
const REASONING_PARAMETERS = new Set(['reasoning', 'reasoning_effort', 'include_reasoning'])

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value.filter((item): item is string => typeof item === 'string')
  return items.length > 0 ? items : undefined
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

/**
 * The chat filter must see every declared output, including ones OpenCode has
 * no modality name for (`embeddings`, `decisions`, `rerank`, `transcription`,
 * `3d`). Normalising first would erase those and let non-chat models through.
 */
function rawModalities(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined

  const result = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0)

  return result.length > 0 ? result : undefined
}

/**
 * Routerai quotes prices per single token and declares the unit next to each
 * price. Only token-priced sides become OpenCode's per-million `cost`; an
 * `image_output`, `seconds`, or `request` unit would turn into a nonsense
 * per-token figure, so such entries keep no cost at all.
 */
function perMillionTokenCost(value: unknown, unit: unknown): number | undefined {
  if (unit !== 'token') return undefined

  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : undefined

  if (typeof parsed !== 'number' || !Number.isFinite(parsed) || parsed < 0) return undefined
  const perMillion = parsed * 1_000_000
  return Number.isFinite(perMillion) ? Number(perMillion.toPrecision(15)) : undefined
}

export function createRouterAIEnricher(_data: unknown): ModelEnricher {
  return {
    enrich(model, context) {
      const architecture = record(model.architecture)
      const declaredOutputs = rawModalities(architecture?.output_modalities)
      const outputModalities = modalities(architecture?.output_modalities)
      if (context.filterNonChat && declaredOutputs && !declaredOutputs.includes('text')) {
        return { skip: true }
      }

      const result: Record<string, unknown> = {}

      const name = model.name
      if (typeof name === 'string' && name.trim().length > 0) {
        result.metadataName = name.trim()
      }

      // Routerai publishes no output-token limit; createModelLimits applies the
      // plugin default bounded by the context window.
      const limits = createModelLimits(positiveNumber(model.context_length))
      if (limits) result.limit = limits

      const inputModalities = modalities(architecture?.input_modalities)
      if (inputModalities || outputModalities) {
        result.modalities = {
          ...(inputModalities ? { input: inputModalities } : {}),
          ...(outputModalities ? { output: outputModalities } : {}),
        }
      }

      const pricing = record(model.pricing)
      const units = record(model.pricing_units)
      const input = perMillionTokenCost(pricing?.prompt, units?.prompt)
      const output = perMillionTokenCost(pricing?.completion, units?.completion)
      if (input !== undefined && output !== undefined) {
        const cacheRead = perMillionTokenCost(pricing?.input_cache_read, units?.input_cache_read)
        const cacheWrite = perMillionTokenCost(pricing?.input_cache_write, units?.input_cache_write)
        result.cost = {
          input,
          output,
          ...(cacheRead !== undefined && cacheRead > 0 ? { cache_read: cacheRead } : {}),
          ...(cacheWrite !== undefined && cacheWrite > 0 ? { cache_write: cacheWrite } : {}),
        }
      }

      const supportedParameters = stringList(model.supported_parameters) ?? []
      if (supportedParameters.includes('tools') || supportedParameters.includes('tool_choice')) {
        result.toolCall = true
      }
      if (supportedParameters.length > 0) {
        result.temperature = supportedParameters.includes('temperature')
      }

      if (supportedParameters.some((parameter) => REASONING_PARAMETERS.has(parameter))) {
        result.reasoning = true
      }

      return result
    },
  }
}
