# kodikrouter and routerai Model Info Formats — Design

Date: 2026-12-08
Status: approved by the user (approach A: two separate provider-specific formats; the third provider stays on the existing `litellm-inline`)

## Intent

The user runs `opencode-models-discovery` (fork `viorn/opencode-models-discovery`) against three OpenAI-compatible providers. Two of them expose metadata the plugin currently misreads, so the discovered inventory shows wrong limits, no prices, and no reasoning support. The goal is accurate per-model metadata for those two providers without a second metadata request and without changing any existing format.

## Goals

- `modelInfoFormat: "kodikrouter"` reads the provider's native inline fields.
- `modelInfoFormat: "routerai"` reads the provider's OpenRouter-like inline fields plus its own `pricing_units` semantics.
- Both formats filter non-chat models only when `filterNonChat` is enabled (default `true`).
- Documentation, assistant guidance, and tests ship with the code.

## Non-goals

- No new format for `openintegration.inc`: it is a LiteLLM proxy and the existing `"litellm-inline"` format already covers it.
- No renaming or behavior change of existing formats (`"openrouter"`, `"litellm"`, `"litellm-inline"`, …).
- No output-token limit guessing for routerai: the provider publishes none.

## Current state (verified against live responses)

| Provider | Today (`"openrouter"`) | Actual response shape |
|---|---|---|
| kodikrouter | context `200000`, output `32000`, no cost | `context_window`, root-level `max_completion_tokens`, `input_price_per_1m` / `output_price_per_1m`, `api_surfaces`, `reasoning.supported_efforts` |
| routerai | context correct, output `32000`, reasoning undetected, non-text models kept | `context_length`, `pricing.*` per token with `pricing_units`, `supported_parameters` only (no `reasoning` object, no output limit) |
| openintegration.inc | not configured | LiteLLM `/v1/models` + `/v1/model/info`, covered by `"litellm-inline"` |

## Approaches considered

- **A. One format per provider (chosen).** Each module reads exactly one response shape. Predictable, small, mirrors `openrouter.ts` / `omniroute.ts`. Cost: two nearly parallel files.
- **B. One generic "openai-native" format** reading both alias sets. Rejected: the providers differ in pricing units, surface fields, and reasoning declarations, so the generic module would branch per provider anyway.
- **C. Only kodikrouter, patch routerai via static overrides.** Rejected: leaves routerai reasoning and non-text filtering unsolved and requires hand-maintained limits.

## Design

Two modules under `src/utils/model-info/`, each exporting a factory that returns a `ModelEnricher`:

- `createKodikrouterEnricher(_data: unknown): ModelEnricher`
- `createRouterAIEnricher(_data: unknown): ModelEnricher`

Both are registered in `MODEL_ENRICHERS` and resolved through the inline branch of `resolveModelInfoEnricher`, so discovery makes exactly one request (the model list). Enum values `ModelInfoFormat.Kodikrouter` and `ModelInfoFormat.RouterAI` are additive; unknown-format handling already warns and degrades.

Field mapping:

| Output | kodikrouter source | routerai source |
|---|---|---|
| `limit.context` | `context_window` | `context_length` |
| `limit.output` | `max_completion_tokens`, bounded by context | not published — plugin default |
| `cost.input` / `cost.output` | `input_price_per_1m` / `output_price_per_1m` as-is | `pricing.prompt` / `completion` × 1e6, only when `pricing_units` say `token` |
| `cost.cache_read` / `cache_write` | not published | `pricing.input_cache_read` / `input_cache_write`, positive only |
| `modalities` | `architecture.*_modalities` | `architecture.*_modalities` |
| `toolCall` / `temperature` | `supported_parameters` | `supported_parameters` |
| `reasoning` | `reasoning.mandatory` / `default_enabled` / efforts | `supported_parameters` contains a reasoning parameter |
| `variants` | `reasoning.supported_efforts` | none published |
| `metadataName` | not published | `name` |
| non-chat filter | `api_surfaces` lacks `chat` | `output_modalities` lacks `text` |

Robustness rules: unusable values (`null`, strings, negatives, `0` context) leave the field unset; an explicit `0` price is kept; missing surface information never filters a model out; enrichment never throws.

## What is left to the builder

Test fixture values, file-internal helper naming, and doc wording. The plan pins the observable behavior.
