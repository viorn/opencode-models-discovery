# Дизайн: конфигсируемые reasoning-effort для LocalAI

Дата: 2026-12-09
Ветка: `fix/localai-reasoning-toggle`
Статус: ожидает одобрения

## Проблема

1. Для моделей с флагом `thinking` плагин эмитит единственный вариант
   `none` c `reasoningEffort: 'none'`
   (`src/utils/model-info/localai.ts:119`). LocalAI v5.0.1 валидирует
   `reasoning_effort` в Jinja-шаблоне модели и отвергает `none` → HTTP 500.
   Комментарий в коде (строки 115–118) ошибочно утверждает, что `none`
   выключает размышление.
2. LocalAI не отдаёт список поддерживаемых уровней effort ни через один
   публичный эндпоинт (проверено по исходникам v5.0.1: валидация живёт в
   шаблоне модели, ни один HTTP-маршрут не возвращает efforts или текст
   шаблона). Значит, список можно получить только из конфига.
3. Полностью выключить thinking можно только через
   `chat_template_kwargs: { enable_thinking: false }`:
   `reasoning_effort: "off"` → 500 («Conflicting thinking settings»).

## Доказательная база (живой матрикс, `qwen4-35b-a3b-iq2s` @ 192.168.1.134:9090)

| `reasoning_effort` | `enable_thinking` | Результат |
|---|---|---|
| `low` / `high` / `xhigh` | — | 200 |
| (отсутствует) | — | 200 |
| `none` / `medium` / `minimal` / `max` / `disabled` | — | 500 |
| `off` | — | 500 |
| — | `false` | 200 (только `content`, без поля `reasoning`) |
| `off` | `false` | 200 |

Дополнительно: рантайм OpenCode сам строит off-варианты встроенных
qwen/glm/minimax-моделей через `body: { chat_template_kwargs: … }`
(бинарник: `Dt=(n)=>({body:{chat_template_kwargs:n}})`), а `mapV1Variant`
(`src/core/model-mapper.ts:69–97`) уже пробрасывает `body` варианта.
Форма официально поддерживаема.

## Решения

1. **Опция `reasoningEfforts: string[]` в конфиге провайдера** (внутри
   `modelsDiscovery`). Выбран пользователем: «конфиг с дефолтом». Список
   специфичен для Jinja-шаблона каждой модели и не узнаётся из API.
2. **Дефолт — проверенный набор `["low", "high", "xhigh"]`**, переопределяется
   конфигом. Дефолт живёт в модуле формата localai (провайдер-специфичное
   знание), а не в парсере опций.
3. **Фиксированный off-вариант** `off` →
   `body: { chat_template_kwargs: { enable_thinking: false } }`.
   Эмитится всегда для thinking-моделей, конфигом не отключается: у модели с
   размышлением должен быть способ его выключить.
4. **`compatibility: { reasoningField: 'reasoning' }` сохраняется** — LocalAI
   стримит thinking в поле `reasoning`.
5. **Порядок вариантов**: `off`, затем уровни effort из конфига
   (`off, low, high, xhigh`).
6. **Форма effort-варианта** — как раньше: `{ reasoningEffort: <effort> }`;
   OpenCode транслирует `settings.reasoningEffort` в `reasoning_effort`
   запроса.
7. **Опция генерическая** (`ProviderDiscoveryConfig`), но потребляет её пока
   только localai-энричер; остальные форматы её игнорируют.
8. **Кеши**: нормализованный список efforts входит в identity кеша (V2
   `DiscoveryCacheIdentity`, V1 `ProviderModelStoreIdentity`), иначе смена
   списка в конфиге не сбросит закешированные варианты.

## Поток данных

```mermaid
flowchart TD
    A["opencode.jsonc<br/>modelsDiscovery.reasoningEfforts"] --> B["V1: enhance-config.ts<br/>(config hook)"]
    A --> C["V2: provider-config.ts<br/>parseProviderDiscoveryOptions"]
    B --> D["resolveModelInfoEnricher<br/>options.reasoningEfforts"]
    C --> D
    D --> E["ModelEnrichmentContext<br/>.reasoningEfforts"]
    E --> F["createLocalAIEnricher"]
    F --> G{flag thinking?}
    G -- да --> H["variants:<br/>off → body.chat_template_kwargs.enable_thinking=false<br/>+ low/high/xhigh → reasoningEffort"]
    G -- нет --> I[без reasoning]
    H --> J["mapToV1Model / mapToDiscoveredV2Model"]
    I --> J
    J --> K["OpenCode: пикер вариантов"]
```

## Изменения по файлам

| Файл | Изменение |
|---|---|
| `src/types/plugin-config.ts` | `ProviderDiscoveryConfig.reasoningEfforts?: string[]` |
| `src/v2/provider-config.ts` | Парсинг опции: только непустые строки, trim, дедупликация; поле `reasoningEfforts?: readonly string[]` в `ProviderDiscoveryOptions` |
| `src/plugin/enhance-config.ts` | Чтение опции, передача в `resolveModelInfoEnricher`; включение в `cacheIdentity` (V1) |
| `src/plugin/provider-model-store.ts` | `ProviderModelStoreIdentity.reasoningEfforts?: readonly string[]` + сравнение в `hasSameIdentity` |
| `src/core/enricher-resolver.ts` | `ModelInfoResolutionOptions.reasoningEfforts?`; проброс в `createModelEnricher` (общий код LiteLLM/LMStudio/LocalAI — остальные энричеры опцию проигнорируют) |
| `src/core/model-enrichment.ts` | `ModelEnrichmentContext.reasoningEfforts?: readonly string[]` |
| `src/utils/model-info/index.ts` | Фабрика LocalAI получает второй аргумент (options) |
| `src/utils/model-info/localai.ts` | `DEFAULT_LOCALAI_REASONING_EFFORTS = ['low','high','xhigh']`; сборка вариантов `off` + efforts; исправление комментария |
| `src/core/discovery-cache.ts` | `reasoningEfforts` в `DiscoveryCacheIdentity` и проверку в `parseDiscoveryCacheEntry` |
| `src/v2/discovery.ts` | Передача `config.reasoningEfforts` в резолвер и в identity кеша |
| `test/localai-model-info.test.ts` | Обновить утверждения (строки ~90, ~112) под новый формат; добавить тесты дефолта, кастомного списка, дедупликации, absence-thinking |
| `test/v2/model-mapper.test.ts` | Обновить утверждение вариантов (~156) |
| Тесты парсера/кеша (V2) | Новое поведение `reasoningEfforts` в `parseProviderDiscoveryOptions` и cache identity |

## Обработка ошибок

- Невалидные значения `reasoningEfforts` (не строка, пустая строка) молча
  отфильтровываются — тот же паттерн, что у `regexes()` в парсере опций.
- Отсутствующее или пустое-после-фильтрации значение → дефолт
  `["low","high","xhigh"]`. Явного режима «только off» пока нет (отдельный
  кейс, при необходимости — `reasoningEfforts` с незнакомым уровнем не
  трогает поведение сервера, лишь добавляет вариант).
- Сервер, не принимающий `chat_template_kwargs`, даст 500 на off-варианте —
  тот же класс риска, что у текущего `none`; на сервере пользователя форма
  проверена живьём.

## Тестирование

1. Юнит-тесты localai-энричера: дефолтные варианты, кастомный список,
   дедупликация/trim/фильтрация, модели без thinking (вариантов нет),
   off-вариант через `body`.
2. Тесты парсера V2-опций и V1-пути (enhance-config): опция доходит до
   энричера и в кеш-identity.
3. Тесты мапперов: V1-variant и V2-проекция сохраняют `off` и efforts.
4. `npm run typecheck`, линт, полный прогон vitest.
5. Ручная проверка: собрать плагин, поставить в OpenCode, в пикере выбрать
   каждый вариант — ни одного 500; off даёт ответ без поля `reasoning`.

## Вне области зрения

- Generic-фолбэк `['low','medium','high']` (`model-mapper.ts:166`) для
  прочих провайдеров — на сервере пользователя только LocalAI; глобальное
  поведение менять отдельной задачей.
- Путь models.dev (`declaredEfforts` в V2) — актуален только для формата
  `models.dev`.
- Пер-модельные оверрайды efforts и автообнаружение списка через
  эксперименты с сервером.