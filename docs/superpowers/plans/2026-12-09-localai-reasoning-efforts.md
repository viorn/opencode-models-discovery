# План: конфигсируемые reasoning-effort для LocalAI

Дата: 2026-12-09
Ветка: `fix/localai-reasoning-toggle`
Дизайн: `docs/superpowers/specs/2026-12-09-localai-reasoning-efforts-design.md` (утверждён)

## Цель

Починить сломанный вариант `none` (HTTP 500 на LocalAI v5.0.1) и сделать
список reasoning-effort конфигсируемым через `modelsDiscovery.reasoningEfforts`
(дефолт `["low", "high", "xhigh"]`). Выключение thinking — вариант `off`
через `body: { chat_template_kwargs: { enable_thinking: false } }`.

## Итоговая форма вариантов (thinking-модели)

```json
{
  "reasoning": true,
  "variants": {
    "off": { "body": { "chat_template_kwargs": { "enable_thinking": false } } },
    "low": { "reasoningEffort": "low" },
    "high": { "reasoningEffort": "high" },
    "xhigh": { "reasoningEffort": "xhigh" }
  },
  "compatibility": { "reasoningField": "reasoning" }
}
```

`off` всегда первый; порядок efforts — из конфига. `mapV1Variant`
(`src/core/model-mapper.ts:69–97`) уже пробрасывает `body` — мапперы не трогаем.

## Задачи

### Задача 1. localai-энричер: дефолтные efforts + off-вариант

**Файлы:** `src/utils/model-info/localai.ts`, `test/localai-model-info.test.ts`

RED →GREEN:

1. В `test/localai-model-info.test.ts`:
   - обновить хелпер `enrich()` — second arg `options`;
   - обновить утверждения `none` (строки ~90, ~112) под новый формат;
   - добавить: дефолтные variants (`off` + `low/high/xhigh`), кастомный
     список через options, модели без `thinking` — без variants,
     `compatibility.reasoningField: 'reasoning'` сохраняется.
2. В `localai.ts`:
   - `export const DEFAULT_LOCALAI_REASONING_EFFORTS = ['low', 'high', 'xhigh'] as const`;
   - `export function normalizeReasoningEfforts(value: unknown): readonly string[] | undefined`
     — только строки, trim, отбросить пустые, дедупликация; пустой результат → `undefined`
     (общий хелпер для V1/V2 парсеров и кеш-identity);
   - сигнатура фабрики: `createLocalAIEnricher(data: unknown, options?: { readonly reasoningEfforts?: readonly string[] })`;
   - variants: `off` → `body`, затем efforts → `reasoningEffort`;
   - исправить комментарий 115–118 (он утверждает, что `none` выключает thinking — лоожь).
3. В `src/utils/model-info/index.ts:35` пробросить options:
   `[ModelInfoFormat.LocalAI]: (data, options) => createLocalAIEnricher(data, options)`
   (тип `ModelEnricherFactory` уже предполагает второй аргумент — структурно совместимо).

Commit: `fix(localai): replace broken none variant with off + configured efforts`

### Задача 2. Проброс опции через контекст и резолвер

**Файлы:** `src/core/model-enrichment.ts`, `src/core/enricher-resolver.ts`, `src/utils/model-info/localai.ts`, `test/core/enricher-resolver.test.ts`

1. `ModelEnrichmentContext`: добавить `readonly reasoningEfforts?: readonly string[]`.
2. `ModelInfoResolutionOptions`: добавить `readonly reasoningEfforts?: readonly string[]`.
3. `enricher-resolver.ts`: в обоих вызовах `createModelEnricher(format, data, ...)`
   (строки 59 и 120) передавать `{ filterNonChat, reasoningEfforts: options.reasoningEfforts }`.
4. Сигнатуру localai-фабрики перевести на `ModelEnrichmentContext`
   (заменить локальный анонимный тип; `normalizeReasoningEfforts` остаётся экспортом).
5. Тест в `enricher-resolver.test.ts`: `resolveModelInfoEnricher` с
   `reasoningEfforts: ['medium']` → variants содержат `off` + `medium`, без дефолтных.

Commit: `feat(model-info): pass reasoningEfforts through enrichment context`

### Задача 3. V2: парсинг опции + cache identity

**Файлы:** `src/types/plugin-config.ts`, `src/v2/provider-config.ts`,
`src/core/discovery-cache.ts`, `src/v2/discovery.ts`, тесты V2

1. `ProviderDiscoveryConfig`: `reasoningEfforts?: string[]`.
2. `ProviderDiscoveryOptions`: `readonly reasoningEfforts?: readonly string[]`;
   в `parseProviderDiscoveryOptions` — `reasoningEfforts: normalizeReasoningEfforts(value.reasoningEfforts)`
   (импорт из `../utils/model-info/localai.js`; паттерн как у `regexes()`).
3. `DiscoveryCacheIdentity`: `readonly reasoningEfforts?: readonly string[]`;
   в `parseDiscoveryCacheEntry` — сравнение массивов (новый хелпер
   `sameEfforts`: оба undefined → true; иначе length + поэлементно).
4. `discovery.ts`: `config.reasoningEfforts` в identity `readDiscoveryCache`
   (строки 112–118), в `createDiscoveryCacheEntry` (строки 257–262) и в
   `resolveModelInfoEnricher` options (строки 157–162).
5. Тесты:
   - парсер: trim/дедуп/фильтрация мусора, отсутствие → `undefined`;
   - `discovery-cache.test.ts`: identity с `reasoningEfforts` не совпадает
     без него и с другим списком → entry отклоняется;
   - `discovery.test.ts` (если харнесс позволяет): смена `reasoningEfforts`
     сбрасывает кеш.

Commit: `feat(v2): configurable reasoningEfforts with cache identity`

### Задача 4. V1: чтение опции + store identity

**Файлы:** `src/plugin/enhance-config.ts`, `src/plugin/provider-model-store.ts`, тесты V1

1. `ProviderModelStoreIdentity`: `reasoningEfforts?: readonly string[]`;
   `hasSameIdentity` — сравнение через общий хелпер (экспорт из
   `provider-model-store.ts` или дубль `sameEfforts`; выбрать по месту:
   `discovery-cache.ts` уже экспортит `sanitizeSensitiveFields`, добавить
   `sameReasoningEfforts` туда и переиспользовать в обоих сторах).
2. `enhance-config.ts`:
   - прочитать `providerDiscoveryConfig.reasoningEfforts`, нормализовать
     `normalizeReasoningEfforts`;
   - включить в `cacheIdentity` (строки ~273–277);
   - передать в `resolveModelInfoEnricher` options (строки ~329–343).
3. Тесты:
   - `provider-model-store.test.ts`: identity с efforts ≠ без efforts;
   - `plugin.test.ts`: localai-провайдер с `reasoningEfforts: ['medium']` →
     вpersisted-модели variants `off` + `medium` (mock fetch на
     `/v1/models` и `/v1/models/capabilities`).

Commit: `feat(v1): configurable reasoningEfforts with store identity`

### Задача 5. Документация + полная проверка

1. `README.md`: строка `reasoningEfforts` в таблицу frequently used options.
2. `docs/configuration.md`: строка в таблицу опций V1 + обновление localai-строки
   в разделе Model Metadata Enrichment (вместо «on/off `none` variant» —
   «`off` variant via `chat_template_kwargs` plus configurable effort levels»).
3. Проверки (scripts в package.json нет — напрямую):
   - `npx tsc --noEmit -p tsconfig.json`
   - `npx eslint .`
   - `npx vitest run`

Commit: `docs: document reasoningEfforts option`

## Критерии готовности

- [x] Юнит-тесты localai-энричера покрывают дефолт/кастом/off/без-thinking.
- [x] Опция доходит до энричера и в V1, и в V2; входит в обе cache identity.
- [x] `npx vitest run` — все тесты зелёные; typecheck и lint чистые. (5 падений предсуществующие, подтверждены через `git stash` на чистом HEAD; typecheck и eslint чистые)
- [ ] Ручная проверка на сервере пользователя (после сборки плагина):
      каждый вариант в пикере даёт 200; `off` — ответ без поля `reasoning`.