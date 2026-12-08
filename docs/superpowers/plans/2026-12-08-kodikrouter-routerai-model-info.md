# kodikrouter and routerai Model Info Formats Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add two inline `modelInfoFormat` values, `"kodikrouter"` and `"routerai"`, that read limits, pricing, modalities, capabilities, and reasoning from the provider's own `/v1/models` response without a second request.

**Architecture:** Each format is a standalone module in `src/utils/model-info/` exporting a factory that returns a `ModelEnricher` — the same shape as `openrouter.ts` and `omniroute.ts`. Both are registered as inline enrichers (no `modelInfoEndpoint`, no network work in `prepare()`), so `src/core/enricher-resolver.ts` needs them only in its inline branch. No new endpoint, no config migration, no breaking change.

**Tech Stack:** TypeScript, ESM, esbuild bundle, vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-kodikrouter-routerai-model-info-design.md`

## Global Constraints

- Do not add runtime, peer, or optional dependencies: `npm run check:bundle` fails otherwise.
- Enrichment is best-effort: malformed or missing fields must leave metadata unset, never throw and never reject.
- Never invent values the provider does not publish. `routerai` publishes no output-token limit, so `limit.output` stays the plugin default.
- Prices written to `cost` are per million tokens, `cost.cache_read` / `cost.cache_write` are flat keys.
- `filterNonChat` defaults to `true`; it must never hide a model whose surface information is absent.
- Existing formats and their behavior stay untouched.

## Review Focus

- `max_completion_tokens: null` (present but null on non-chat kodikrouter entries) — a reasonable user expects the output limit to fall back to the plugin default, not to `0` or `null`.
- `max_completion_tokens` larger than `context_window` — expected: bounded to the context window.
- Explicit zero prices (`output_price_per_1m: 0` on 296 kodikrouter models, zero `completion` on 4 routerai models) — expected: `0` is a real price and is kept.
- Non-token `pricing_units` (`image_output`, `seconds`, `request`) on routerai entries — expected: no `cost` at all rather than a nonsense per-token figure.
- Missing or non-array `api_surfaces` (kodikrouter) / `architecture.output_modalities` (routerai) — expected: the model is kept, not filtered out.

---

### Task 1: `kodikrouter` enricher

**Files:**
- Create: `src/utils/model-info/kodikrouter.ts`
- Modify: `src/types/plugin-config.ts:32-46` (add `Kodikrouter = 'kodikrouter'` to `ModelInfoFormat`)
- Modify: `src/utils/model-info/index.ts` (import, `MODEL_ENRICHERS` entry)
- Test: `test/kodikrouter-model-info.test.ts`

**Interfaces:**
- Consumes: `ModelEnricher`, `ModelEnrichmentContext`, `ModelEnrichmentResult` from `src/core/model-enrichment.ts`; `createModelLimits` from `src/core/model-types.ts`.
- Produces: `export function createKodikrouterEnricher(_data: unknown): ModelEnricher`, registered under `ModelInfoFormat.Kodikrouter`.

- [ ] **Step 1: Write the failing test**

```typescript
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/kodikrouter-model-info.test.ts`
Expected: FAIL — `Cannot find module '../src/utils/model-info/kodikrouter'`.

- [ ] **Step 3: Add the enum value**

In `src/types/plugin-config.ts`, add `Kodikrouter = 'kodikrouter',` to `ModelInfoFormat`, keeping the existing alphabetical grouping (`Gproxy`, `Kodikrouter`, `LocalAI`, `LiteLLMInline`).

- [ ] **Step 4: Implement `src/utils/model-info/kodikrouter.ts`**

Signature: `export function createKodikrouterEnricher(_data: unknown): ModelEnricher`.

Behavior, in the order the tests assert it:

1. `limit` — from `context_window` and `max_completion_tokens`, both accepted only when they are finite numbers `> 0` (`null`, strings, and negatives count as absent). Build with `createModelLimits(context, explicitOutput)` so output is bounded by context and falls back to `DEFAULT_OUTPUT_TOKEN_LIMIT` (`Math.min(context, 32000)`); omit `limit` entirely when `context_window` is unusable.
2. `cost` — `input_price_per_1m` / `output_price_per_1m` used as-is (they are already per million, so no scaling) and only when both are finite numbers `>= 0`, so an explicit `0` is kept and a missing side drops the whole `cost`.
3. `modalities` — `architecture.input_modalities` / `output_modalities`, lowercased, `speech` → `audio`, restricted to `text`, `audio`, `image`, `video`, `pdf`, de-duplicated; a side that normalizes to nothing is omitted; omit the key when both sides are absent.
4. `toolCall` — `true` when `supported_parameters` (only when it is an array of strings) includes `tools` or `tool_choice`.
5. `temperature` — `supported_parameters.includes('temperature')`, set only when `supported_parameters` is a non-empty array.
6. `reasoning` — `true` when `reasoning.mandatory === true`, `reasoning.default_enabled === true`, or `reasoning.supported_efforts` yields variants.
7. `variants` — from `reasoning.supported_efforts`, mapped to `{ <effort>: { reasoningEffort: <effort> } }`, restricted to `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; omit when empty.
8. Non-chat filter — when `context.filterNonChat` is true and `api_surfaces` is an array of strings that does not include `chat`, return `{ skip: true }`. An absent, empty, or non-array `api_surfaces` never skips.

Do not set `metadataName`: kodikrouter publishes no display name.

- [ ] **Step 5: Register the enricher**

In `src/utils/model-info/index.ts`, import `createKodikrouterEnricher` and add `[ModelInfoFormat.Kodikrouter]: (data) => createKodikrouterEnricher(data),` to `MODEL_ENRICHERS`.

- [ ] **Step 6: Run test to verify it passes**

Run: `npx vitest run test/kodikrouter-model-info.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 7: Commit**

```bash
git add src/utils/model-info/kodikrouter.ts src/utils/model-info/index.ts src/types/plugin-config.ts test/kodikrouter-model-info.test.ts
git commit -m "feat: add kodikrouter model info format"
```

---

### Task 2: `routerai` enricher

**Files:**
- Create: `src/utils/model-info/routerai.ts`
- Modify: `src/types/plugin-config.ts:32-46` (add `RouterAI = 'routerai'`)
- Modify: `src/utils/model-info/index.ts` (import, `MODEL_ENRICHERS` entry)
- Test: `test/routerai-model-info.test.ts`

**Interfaces:**
- Consumes: same core types as Task 1.
- Produces: `export function createRouterAIEnricher(_data: unknown): ModelEnricher`, registered under `ModelInfoFormat.RouterAI`.

- [ ] **Step 1: Write the failing test**

```typescript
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

  it('detects reasoning from supported parameters alone', () => {
    const enricher = createRouterAIEnricher(null)

    expect(enricher.enrich({ id: 'a/b', supported_parameters: ['include_reasoning'] }, { filterNonChat: true }))
      .toEqual({ reasoning: true })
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/routerai-model-info.test.ts`
Expected: FAIL — `Cannot find module '../src/utils/model-info/routerai'`.

- [ ] **Step 3: Add the enum value**

In `src/types/plugin-config.ts`, add `RouterAI = 'routerai',` to `ModelInfoFormat` after `OpenRouter`.

- [ ] **Step 4: Implement `src/utils/model-info/routerai.ts`**

Signature: `export function createRouterAIEnricher(_data: unknown): ModelEnricher`.

Behavior, in the order the tests assert it:

1. `metadataName` — non-empty trimmed `name`.
2. `limit` — `context_length` only; routerai publishes no output-token limit, so call `createModelLimits(context)` and let the default `Math.min(context, 32000)` stand. Omit when `context_length` is unusable.
3. `cost` — read `pricing.prompt` / `pricing.completion` (numbers or numeric strings) and multiply by `1_000_000`; require `pricing_units.prompt` and `pricing_units.completion` to both be `"token"` (missing `pricing_units` counts as absent → no cost). Keep `0`. Add `cache_read` from `pricing.input_cache_read` and `cache_write` from `pricing.input_cache_write` only when positive. Round the scaled value with `Number(value.toPrecision(15))` so float noise does not leak into config.
4. `modalities` — `architecture.input_modalities` / `output_modalities` with the same normalization as Task 1.
5. `toolCall` / `temperature` — same rules as Task 1.
6. `reasoning` — `true` when `supported_parameters` contains `reasoning`, `reasoning_effort`, or `include_reasoning`. No `variants`: routerai publishes no effort tiers.
7. Non-chat filter — when `context.filterNonChat` is true and `architecture.output_modalities` is an array of strings whose normalized form lacks `text`, return `{ skip: true }`. Absent or non-array `output_modalities` never skips.

- [ ] **Step 5: Register the enricher**

In `src/utils/model-info/index.ts`, import `createRouterAIEnricher` and add `[ModelInfoFormat.RouterAI]: (data) => createRouterAIEnricher(data),` to `MODEL_ENRICHERS`.

- [ ] **Step 6: Run test to verify it passes**

Run: `npx vitest run test/routerai-model-info.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 7: Commit**

```bash
git add src/utils/model-info/routerai.ts src/utils/model-info/index.ts src/types/plugin-config.ts test/routerai-model-info.test.ts
git commit -m "feat: add routerai model info format"
```

---

### Task 3: Pipeline wiring, end-to-end tests, and docs

**Files:**
- Modify: `src/core/enricher-resolver.ts:68-75` (inline format branch)
- Modify: `test/v2/enrichment.test.ts` (two new cases)
- Modify: `src/plugin/commands.ts:124-131` and `:153-160` (option and guidance lists)
- Modify: `docs/configuration.md:352-370` (format count and table rows)
- Modify: `README.md:108` (supported format list)

**Interfaces:**
- Consumes: `createKodikrouterEnricher` / `createRouterAIEnricher` and `ModelInfoFormat.Kodikrouter` / `ModelInfoFormat.RouterAI` from Tasks 1–2.
- Produces: nothing new; both formats resolve through the shared discovery pipeline with no extra request.

- [ ] **Step 1: Write the failing end-to-end tests**

Append to `test/v2/enrichment.test.ts`, inside the existing `describe`:

```typescript
  it("enriches kodikrouter models inline without a second request", async () => {
    const options = new Map([
      ["local", parseProviderDiscoveryOptions({
        enabled: true,
        smartModelName: true,
        modelInfoFormat: ModelInfoFormat.Kodikrouter,
      })!],
    ])

    const fetcher = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        object: "list",
        data: [{
          id: "deepseek/deepseek-v4.1-flash-1017:tee",
          context_window: 1_048_576,
          max_completion_tokens: 943_718,
          input_price_per_1m: 0.3,
          output_price_per_1m: 1.2,
          api_surfaces: ["chat"],
          supported_parameters: ["tools", "reasoning"],
          reasoning: { mandatory: false, default_enabled: true, supported_efforts: ["high", "low"] },
        }, {
          id: "recraft/recraft-v4",
          context_window: 8_000,
          api_surfaces: ["images"],
        }],
      }),
    }) as Response)

    const inventory = await discoverInventory([{
      id: "local",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "http://127.0.0.1:1234/v1" },
    }], options, fetcher as unknown as typeof fetch)

    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith("http://127.0.0.1:1234/v1/models", expect.anything())

    const model = inventory.get("local")?.get("deepseek/deepseek-v4.1-flash-1017:tee")
    expect(model?.limit.context).toBe(1_048_576)
    expect(model?.limit.output).toBe(943_718)
    expect(model?.cost).toEqual({ input: 0.3, output: 1.2 })
    expect(model?.reasoning).toBe(true)
    expect(model?.capabilities.tools).toBe(true)
    expect(inventory.get("local")?.has("recraft/recraft-v4")).toBe(false)
  })

  it("enriches routerai models inline and keeps non-text models when filtering is off", async () => {
    const options = new Map([
      ["local", parseProviderDiscoveryOptions({
        enabled: true,
        smartModelName: true,
        modelInfoFormat: ModelInfoFormat.RouterAI,
        filterNonChat: false,
      })!],
    ])

    const fetcher = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        data: [{
          id: "deepseek/deepseek-v4.1-flash",
          name: "DeepSeek: DeepSeek V4.1 Flash",
          context_length: 1_048_576,
          architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
          pricing: { prompt: 1.666669004e-05, completion: 5.000007012e-05 },
          pricing_units: { prompt: "token", completion: "token" },
          supported_parameters: ["reasoning", "tools"],
        }, {
          id: "qwen/qwen-audio-3.1-tts-plus",
          architecture: { output_modalities: ["speech"] },
        }],
      }),
    }) as Response)

    const inventory = await discoverInventory([{
      id: "local",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "http://127.0.0.1:1234/v1" },
    }], options, fetcher as unknown as typeof fetch)

    expect(fetcher).toHaveBeenCalledTimes(1)

    const model = inventory.get("local")?.get("deepseek/deepseek-v4.1-flash")
    expect(model?.name).toBe("DeepSeek: DeepSeek V4.1 Flash")
    expect(model?.limit.context).toBe(1_048_576)
    expect(model?.cost).toEqual({ input: 16.66669004, output: 50.00007012 })
    expect(model?.reasoning).toBe(true)
    expect(inventory.get("local")?.has("qwen/qwen-audio-3.1-tts-plus")).toBe(true)
  })
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run test/v2/enrichment.test.ts`
Expected: FAIL — both new cases get no enrichment because `resolveModelInfoEnricher` returns `undefined` for an unlisted inline format, so `limit.context` is the `DEFAULT_CONTEXT_TOKEN_LIMIT` (`200000`).

- [ ] **Step 3: Register both formats as inline enrichers**

In `src/core/enricher-resolver.ts`, extend the inline branch condition (`ModelInfoFormat.Bifrost | VLLM | LlamaSwap | OmniRoute | OpenRouter`) with `ModelInfoFormat.Kodikrouter` and `ModelInfoFormat.RouterAI`. They must not join the `LiteLLM | LiteLLMInline | LMStudio | LocalAI` branch, which performs a metadata request.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run test/v2/enrichment.test.ts`
Expected: PASS, including the pre-existing cases.

- [ ] **Step 5: Update the assistant guidance in `src/plugin/commands.ts`**

Add to the supported-options list, after the `openrouter` line:

```
- modelInfoFormat="kodikrouter": read kodikrouter's inline /v1/models context_window, max_completion_tokens, per-million prices, modalities, and reasoning efforts without another request
- modelInfoFormat="routerai": read routerai's inline /v1/models context_length, per-token pricing, modalities, and reasoning flags without another request
```

Add to the guidance list, after the `openrouter` line:

```
- use modelInfoFormat="kodikrouter" only for kodikrouter /v1/models responses; it filters models without a "chat" api_surfaces entry when filterNonChat is on
- use modelInfoFormat="routerai" only for routerai /v1/models responses; it publishes no output-token limit, so limit.output stays at the plugin default
```

- [ ] **Step 6: Update `docs/configuration.md`**

In the enrichment section, change "supports eleven model info formats" to "supports thirteen model info formats" and add two table rows after `"openrouter"`:

```
| `"kodikrouter"` | Fields in kodikrouter's `/v1/models` response | No | Reads inline `context_window`, `max_completion_tokens`, per-million prices, modalities, capabilities, and reasoning efforts; filters models whose `api_surfaces` lacks `chat` when `filterNonChat` is on |
| `"routerai"` | Fields in routerai's `/v1/models` response | No | Reads inline `context_length`, per-token pricing, modalities, capabilities, and reasoning flags; publishes no output-token limit, so `limit.output` stays at the plugin default |
```

- [ ] **Step 7: Update `README.md`**

Add `kodikrouter` and `routerai` to the supported-format list on the `modelInfoFormat` line, keeping alphabetical order.

- [ ] **Step 8: Run the full verification suite**

Run: `npm run typecheck && npm run lint && npx vitest run`
Expected: typecheck clean, lint clean, all tests pass.

- [ ] **Step 9: Commit**

```bash
git add src/core/enricher-resolver.ts test/v2/enrichment.test.ts src/plugin/commands.ts docs/configuration.md README.md
git commit -m "feat: wire kodikrouter and routerai formats into discovery and docs"
```

---

### Task 4: Bundle check and local provider verification

**Files:** none modified unless the bundle check fails.

**Interfaces:**
- Consumes: the committed `src/` tree from Tasks 1–3.
- Produces: a `dist` build usable by the user's `opencode.jsonc` via the fork's `dist` branch.

- [ ] **Step 1: Verify the bundle contract**

Run: `npm run build && npm run check:bundle`
Expected: build succeeds; `check:bundle` reports no installable dependencies.

- [ ] **Step 2: Verify against live provider responses**

Run: `node --input-type=module -e "..."` that imports `dist/runtime.js` is not required; instead replay the two fixtures saved during design under `/tmp/opencode/prov.json` through the compiled enrichers:

```bash
npx vitest run test/kodikrouter-model-info.test.ts test/routerai-model-info.test.ts
```

Then, with the plugin pointed at the fork build, restart OpenCode and confirm `models_discovery_status` shows kodikrouter models at `context 1048576 / output 943718` with cost, and routerai models with reasoning enabled and non-text models excluded.

- [ ] **Step 3: Report the result**

Record the observed limits for one model per provider in the task protocol file. Do not commit generated `dist` output on this branch: the fork's `dist` branch carries release builds.
