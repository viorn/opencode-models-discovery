import { describe, expect, it } from 'vitest'
import { createKodikrouterEnricher } from '../src/utils/model-info/kodikrouter'

describe('kodikrouter model info enricher', () => {
  it('extracts inline metadata from a kodikrouter model entry', () => {
    const result = createKodikrouterEnricher(null).enrich({
      id: 'deepseek/deepseek-v4.1-flash-1017:tee',
      context_window: 1_048_576,
      max_completion_tokens: 943_718,
      input_price_per_1m: 0.3,
      output_price_per_1m: 1.2,
      api_surfaces: ['chat'],
      architecture: {
        input_modalities: ['text', 'image'],
        output_modalities: ['text'],
      },
      supported_parameters: ['reasoning', 'reasoning_effort', 'tools', 'temperature'],
      reasoning: {
        mandatory: false,
        default_enabled: true,
        default_effort: 'high',
        supported_efforts: ['max', 'high', 'low', 'none'],
      },
    }, { filterNonChat: true })

    expect(result).toEqual({
      limit: { context: 1_048_576, output: 943_718 },
      modalities: { input: ['text', 'image'], output: ['text'] },
      cost: { input: 0.3, output: 1.2 },
      reasoning: true,
      variants: {
        max: { reasoningEffort: 'max' },
        high: { reasoningEffort: 'high' },
        low: { reasoningEffort: 'low' },
        none: { reasoningEffort: 'none' },
      },
      toolCall: true,
      temperature: true,
    })
  })

  it('keeps an explicit zero output price and bounds output by context', () => {
    const result = createKodikrouterEnricher(null).enrich({
      id: 'scaledown/summarize',
      context_window: 32_768,
      max_completion_tokens: 64_000,
      input_price_per_1m: 0.04,
      output_price_per_1m: 0,
      api_surfaces: ['chat'],
    }, { filterNonChat: true })

    expect(result).toEqual({
      limit: { context: 32_768, output: 32_768 },
      cost: { input: 0.04, output: 0 },
    })
  })

  it('leaves a null max_completion_tokens unset', () => {
    const result = createKodikrouterEnricher(null).enrich({
      id: 'moondream/moondream3-preview',
      context_window: 32_000,
      max_completion_tokens: null,
      input_price_per_1m: 0.3,
      output_price_per_1m: 2.5,
      api_surfaces: ['chat'],
    }, { filterNonChat: true })

    expect(result).toEqual({
      limit: { context: 32_000, output: 32_000 },
      cost: { input: 0.3, output: 2.5 },
    })
  })

  it('skips non-chat surfaces only when filterNonChat is enabled', () => {
    const enricher = createKodikrouterEnricher(null)
    const imageOnly = { id: 'recraft/recraft-v4', context_window: 8_000, api_surfaces: ['images'] }
    const chatAndImages = { id: 'google/gemini-3.1-flash-image-preview', context_window: 65_536, api_surfaces: ['chat', 'images'] }

    expect(enricher.enrich(imageOnly, { filterNonChat: true })).toEqual({ skip: true })
    expect(enricher.enrich(imageOnly, { filterNonChat: false })).toEqual({ limit: { context: 8_000, output: 8_000 } })
    expect(enricher.enrich(chatAndImages, { filterNonChat: true })).toEqual({ limit: { context: 65_536, output: 32_000 } })
  })

  it('keeps models whose surface list is absent or malformed', () => {
    const enricher = createKodikrouterEnricher(null)

    expect(enricher.enrich({ id: 'unknown/model', context_window: 16_000 }, { filterNonChat: true }))
      .toEqual({ limit: { context: 16_000, output: 16_000 } })
    expect(enricher.enrich({ id: 'unknown/model', context_window: 16_000, api_surfaces: 'chat' }, { filterNonChat: true }))
      .toEqual({ limit: { context: 16_000, output: 16_000 } })
  })

  it('detects reasoning from supported parameters when the reasoning object is inert', () => {
    const enricher = createKodikrouterEnricher(null)

    expect(enricher.enrich({
      id: 'qwen/qwen3.5-flash-02-23',
      supported_parameters: ['reasoning', 'temperature'],
      reasoning: { mandatory: false },
    }, { filterNonChat: true })).toEqual({ temperature: true, reasoning: true })

    expect(enricher.enrich({
      id: 'kodikrouter/auto',
      supported_parameters: ['include_reasoning', 'reasoning_effort'],
      reasoning: null,
    }, { filterNonChat: true })).toEqual({ temperature: false, reasoning: true })

    expect(enricher.enrich({
      id: 'rekaai/reka-edge',
      supported_parameters: ['tools'],
      reasoning: { mandatory: false },
    }, { filterNonChat: true })).toEqual({ toolCall: true, temperature: false })
  })

  it('leaves malformed optional metadata unset', () => {
    const result = createKodikrouterEnricher(null).enrich({
      id: 'provider/model',
      context_window: 0,
      max_completion_tokens: '8192',
      input_price_per_1m: -1,
      output_price_per_1m: 'free',
      architecture: { input_modalities: ['unsupported'] },
      supported_parameters: 'tools',
      reasoning: { supported_efforts: ['ultra'] },
    }, { filterNonChat: true })

    expect(result).toEqual({})
  })
})
