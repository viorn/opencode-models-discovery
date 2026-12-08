import type { ModelEnricher } from '../../core/model-enrichment'
import { createModelLimits } from '../../core/model-types'

const SUPPORTED_MODALITIES = new Set(['text', 'audio', 'image', 'video', 'pdf'])
const SUPPORTED_REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const REASONING_PARAMETERS = new Set(['reasoning', 'reasoning_effort', 'include_reasoning'])

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** Kodikrouter prices are already quoted per million tokens, so no scaling happens here. */
function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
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

function reasoningVariants(value: unknown): Record<string, { reasoningEffort: string }> | undefined {
  const efforts = stringList(record(value)?.supported_efforts)
  if (!efforts) return undefined

  const variants: Record<string, { reasoningEffort: string }> = {}
  for (const effort of efforts) {
    const normalized = effort.trim().toLowerCase()
    if (SUPPORTED_REASONING_EFFORTS.has(normalized)) {
      variants[normalized] = { reasoningEffort: normalized }
    }
  }

  return Object.keys(variants).length > 0 ? variants : undefined
}

export function createKodikrouterEnricher(_data: unknown): ModelEnricher {
  return {
    enrich(model, context) {
      const surfaces = stringList(model.api_surfaces)
      if (context.filterNonChat && surfaces && !surfaces.includes('chat')) {
        return { skip: true }
      }

      const result: Record<string, unknown> = {}

      const limits = createModelLimits(positiveNumber(model.context_window), positiveNumber(model.max_completion_tokens))
      if (limits) result.limit = limits

      const input = nonNegativeNumber(model.input_price_per_1m)
      const output = nonNegativeNumber(model.output_price_per_1m)
      if (input !== undefined && output !== undefined) {
        result.cost = { input, output }
      }

      const architecture = record(model.architecture)
      const inputModalities = modalities(architecture?.input_modalities)
      const outputModalities = modalities(architecture?.output_modalities)
      if (inputModalities || outputModalities) {
        result.modalities = {
          ...(inputModalities ? { input: inputModalities } : {}),
          ...(outputModalities ? { output: outputModalities } : {}),
        }
      }

      const supportedParameters = stringList(model.supported_parameters) ?? []
      if (supportedParameters.includes('tools') || supportedParameters.includes('tool_choice')) {
        result.toolCall = true
      }
      if (supportedParameters.length > 0) {
        result.temperature = supportedParameters.includes('temperature')
      }

      const reasoning = record(model.reasoning)
      const variants = reasoningVariants(reasoning)
      if (variants) result.variants = variants
      // A `reasoning` object that only says `mandatory: false` does not mean the
      // model lacks reasoning; accepting the reasoning parameters does.
      if (
        reasoning?.mandatory === true ||
        reasoning?.default_enabled === true ||
        variants ||
        supportedParameters.some((parameter) => REASONING_PARAMETERS.has(parameter))
      ) {
        result.reasoning = true
      }

      return result
    },
  }
}
