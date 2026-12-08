import { describe, expect, it } from 'vitest'
import { createRouterAIEnricher } from '../src/utils/model-info/routerai'

describe('routerai model info enricher', () => {
  it('extracts inline metadata from a routerai model entry', () => {
    const result = createRouterAIEnricher(null).enrich({
      id: 'deepseek/deepseek-v4.1-flash',
      name: 'DeepSeek: DeepSeek V4.1 Flash',
      context_length: 1_048_576,
      architecture: {
        input_modalities: ['text', 'image'],
        output_modalities: ['text'],
      },
      pricing: {
        prompt: 1.666669004e-05,
        completion: 5.000007012e-05,
        input_cache_read: 5.000007012e-07,
        input_cache_write: 6.76407875e-05,
      },
      pricing_units: {
        prompt: 'token',
        completion: 'token',
        input_cache_read: 'token',
        input_cache_write: 'token',
      },
      supported_parameters: ['reasoning', 'reasoning_effort', 'tools', 'temperature'],
    }, { filterNonChat: true })

    expect(result).toEqual({
      metadataName: 'DeepSeek: DeepSeek V4.1 Flash',
      limit: { context: 1_048_576, output: 32_000 },
      modalities: { input: ['text', 'image'], output: ['text'] },
      cost: { input: 16.66669004, output: 50.00007012, cache_read: 0.5000007012, cache_write: 67.6407875 },
      reasoning: true,
      toolCall: true,
      temperature: true,
    })
  })

  it('drops cost when pricing units are not tokens', () => {
    const result = createRouterAIEnricher(null).enrich({
      id: 'recraft/recraft-v4',
      name: 'Recraft: Recraft V4',
      architecture: { output_modalities: ['image'] },
      pricing: { image_output: 0.04 },
      pricing_units: { image_output: 'image' },
    }, { filterNonChat: false })

    expect(result).toEqual({
      metadataName: 'Recraft: Recraft V4',
      modalities: { output: ['image'] },
    })
  })

  it('skips non-text output models only when filterNonChat is enabled', () => {
    const enricher = createRouterAIEnricher(null)
    const speechOnly = { id: 'qwen/qwen-audio-3.1-tts-plus', architecture: { output_modalities: ['speech'] }, context_length: 32_000 }
    const chatWithImageInput = { id: 'deepseek/deepseek-v4-flash-vision-exp', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } }

    expect(enricher.enrich(speechOnly, { filterNonChat: true })).toEqual({ skip: true })
    expect(enricher.enrich(speechOnly, { filterNonChat: false }))
      .toEqual({ limit: { context: 32_000, output: 32_000 }, modalities: { output: ['audio'] } })
    expect(enricher.enrich(chatWithImageInput, { filterNonChat: true }))
      .toEqual({ modalities: { input: ['text', 'image'], output: ['text'] } })
  })

  it('skips non-text outputs that OpenCode has no modality name for', () => {
    const enricher = createRouterAIEnricher(null)

    expect(enricher.enrich({ id: 'a/embed', architecture: { output_modalities: ['embeddings'] } }, { filterNonChat: true }))
      .toEqual({ skip: true })
    expect(enricher.enrich({ id: 'a/decision', architecture: { output_modalities: ['decisions'] } }, { filterNonChat: true }))
      .toEqual({ skip: true })
    expect(enricher.enrich({ id: 'a/rerank', architecture: { output_modalities: ['rerank'] } }, { filterNonChat: true }))
      .toEqual({ skip: true })
    expect(enricher.enrich({ id: 'a/embed', architecture: { output_modalities: ['embeddings'] } }, { filterNonChat: false }))
      .toEqual({})
    expect(enricher.enrich({ id: 'a/mixed', architecture: { output_modalities: ['text', 'audio'] } }, { filterNonChat: true }))
      .toEqual({ modalities: { output: ['text', 'audio'] } })
  })

  it('detects reasoning from supported parameters alone', () => {
    const enricher = createRouterAIEnricher(null)

    expect(enricher.enrich({ id: 'a/b', supported_parameters: ['include_reasoning'] }, { filterNonChat: true }))
      .toEqual({ reasoning: true, temperature: false })
    expect(enricher.enrich({ id: 'a/b', supported_parameters: ['temperature'] }, { filterNonChat: true }))
      .toEqual({ temperature: true })
  })

  it('leaves malformed optional metadata unset', () => {
    const result = createRouterAIEnricher(null).enrich({
      id: 'provider/model',
      name: '   ',
      context_length: 0,
      architecture: { input_modalities: ['unsupported'] },
      pricing: { prompt: 'invalid', completion: -1 },
      pricing_units: { prompt: 'token', completion: 'token' },
      supported_parameters: 'tools',
    }, { filterNonChat: true })

    expect(result).toEqual({})
  })
})
