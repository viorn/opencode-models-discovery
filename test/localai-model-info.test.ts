import { describe, expect, it } from 'vitest'
import { createLocalAIEnricher, DEFAULT_LOCALAI_REASONING_EFFORTS, normalizeReasoningEfforts } from '../src/utils/model-info/localai'

function capabilities(entries: Array<Record<string, unknown>>) {
  return { object: 'list', data: entries }
}

function enrich(
  entries: Array<Record<string, unknown>>,
  id = 'test-model',
  filterNonChat = true,
  options?: { readonly reasoningEfforts?: readonly string[] },
) {
  return createLocalAIEnricher(capabilities(entries), { filterNonChat, ...options }).enrich({ id }, { filterNonChat })
}

const thinkingEntry = {
  id: 'ornith-1.5-35b-a3b-q4',
  capabilities: ['chat', 'vision', 'thinking'],
  input_modalities: ['text', 'image'],
  output_modalities: ['text'],
  context_size: 98304,
}

describe('native LocalAI enricher', () => {
  it('maps context_size and modalities from the capabilities listing', () => {
    const result = enrich([{
      id: 'ornith-1.5-9b-q4',
      object: 'model',
      capabilities: ['chat', 'vision'],
      input_modalities: ['text', 'image'],
      output_modalities: ['text'],
      context_size: 262144,
    }], 'ornith-1.5-9b-q4')

    expect(result.limit).toEqual({ context: 262144, output: 32000 })
    expect(result.modalities).toEqual({ input: ['text', 'image'], output: ['text'] })
  })

  it('bounds the output limit to a small context window', () => {
    const result = enrich([{
      id: 'small',
      capabilities: ['chat'],
      input_modalities: ['text'],
      output_modalities: ['text'],
      context_size: 4096,
    }], 'small')

    expect(result.limit).toEqual({ context: 4096, output: 4096 })
  })

  it('keeps modalities when context_size is absent', () => {
    const result = enrich([{
      id: 'no-context',
      capabilities: ['chat'],
      input_modalities: ['text'],
      output_modalities: ['text'],
    }], 'no-context')

    expect(result.limit).toBeUndefined()
    expect(result.modalities).toEqual({ input: ['text'], output: ['text'] })
  })

  it('skips non-chat capabilities when filterNonChat is enabled', () => {
    const entries = [{
      id: 'whisper',
      capabilities: ['transcription'],
      input_modalities: ['audio'],
      output_modalities: ['text'],
      context_size: 4096,
    }]

    expect(enrich(entries, 'whisper', true).skip).toBe(true)
    expect(enrich(entries, 'whisper', false).skip).toBeUndefined()
  })

  it('derives image input from the vision capability flag', () => {
    const result = enrich([{
      id: 'vision-only',
      capabilities: ['chat', 'vision'],
      context_size: 8192,
    }], 'vision-only')

    expect(result.modalities).toEqual({ input: ['text', 'image'] })
  })

  it('ignores models missing from the capabilities listing', () => {
    expect(enrich([{ id: 'other', context_size: 8192 }], 'test-model')).toEqual({})
  })

  it('marks a model with the thinking capability as reasoning-capable with off and default effort variants', () => {
    const result = enrich([{ ...thinkingEntry }], 'ornith-1.5-35b-a3b-q4')

    expect(result.reasoning).toBe(true)
    // LocalAI rejects `reasoning_effort: "none"`, so the only way to turn
    // thinking off is `chat_template_kwargs.enable_thinking: false`.
    expect(result.variants).toEqual({
      off: { body: { chat_template_kwargs: { enable_thinking: false } } },
      low: { reasoningEffort: 'low' },
      high: { reasoningEffort: 'high' },
      xhigh: { reasoningEffort: 'xhigh' },
    })
    // LocalAI streams thinking in the `reasoning` message field.
    expect(result.compatibility).toEqual({ reasoningField: 'reasoning' })
  })

  it('uses configured reasoning efforts instead of the defaults', () => {
    const result = enrich([{ ...thinkingEntry }], 'ornith-1.5-35b-a3b-q4', true, { reasoningEfforts: ['medium'] })

    expect(result.variants).toEqual({
      off: { body: { chat_template_kwargs: { enable_thinking: false } } },
      medium: { reasoningEffort: 'medium' },
    })
  })

  it('normalizes configured efforts and falls back to the defaults when empty', () => {
    expect(normalizeReasoningEfforts([' low ', 'low', '', 42, 'xhigh'])).toEqual(['low', 'xhigh'])
    expect(normalizeReasoningEfforts([])).toBeUndefined()
    expect(normalizeReasoningEfforts('low')).toBeUndefined()
    expect(DEFAULT_LOCALAI_REASONING_EFFORTS).toEqual(['low', 'high', 'xhigh'])

    const result = enrich([{ ...thinkingEntry }], 'ornith-1.5-35b-a3b-q4', true, { reasoningEfforts: [] })
    expect(Object.keys((result.variants ?? {}) as Record<string, unknown>)).toEqual(['off', 'low', 'high', 'xhigh'])
  })

  it('leaves models without the thinking capability without reasoning variants', () => {
    const result = enrich([{ id: 'plain', capabilities: ['chat'], context_size: 8192 }], 'plain')

    expect(result.reasoning).toBeUndefined()
    expect(result.variants).toBeUndefined()
    expect(result.compatibility).toBeUndefined()
  })

  it('accepts the /api/models/capabilities FLAG_ names', () => {
    const entries = [
      {
        id: 'chat-model',
        capabilities: ['FLAG_CHAT', 'FLAG_VISION', 'FLAG_THINKING'],
        context_size: 98304,
      },
      {
        id: 'speech-model',
        capabilities: ['FLAG_TTS'],
        context_size: 4096,
      },
    ]

    const chat = enrich(entries, 'chat-model', true)
    expect(chat.skip).toBeUndefined()
    expect(chat.reasoning).toBe(true)
    expect(chat.variants).toEqual({
      off: { body: { chat_template_kwargs: { enable_thinking: false } } },
      low: { reasoningEffort: 'low' },
      high: { reasoningEffort: 'high' },
      xhigh: { reasoningEffort: 'xhigh' },
    })
    expect(chat.limit).toEqual({ context: 98304, output: 32000 })
    expect(enrich(entries, 'speech-model', true).skip).toBe(true)
    expect(enrich(entries, 'speech-model', false).skip).toBeUndefined()
  })

  it('skips models LocalAI reports as disabled', () => {
    const entries = [{
      id: 'disabled-model',
      capabilities: ['chat'],
      context_size: 262144,
      disabled: true,
    }]

    expect(enrich(entries, 'disabled-model', true)).toEqual({ skip: true })
    expect(enrich(entries, 'disabled-model', false)).toEqual({ skip: true })
  })

  it('keeps a model whose disabled flag is false or absent', () => {
    const entries = [{
      id: 'enabled-model',
      capabilities: ['chat'],
      context_size: 262144,
      disabled: false,
    }]

    expect(enrich(entries, 'enabled-model', true).skip).toBeUndefined()
  })
})