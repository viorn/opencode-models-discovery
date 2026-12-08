import { describe, expect, it, vi } from "vitest"
import { discoverInventory } from "../../src/v2/discovery.js"
import { parseProviderDiscoveryOptions } from "../../src/v2/provider-config.js"
import { ModelInfoFormat } from "../../src/types/plugin-config.js"
import { modelsDevTestUtils } from "../../src/utils/models-dev-fetcher.js"

describe("V2 provider discovery with metadata enrichment", () => {
  it("enriches models using bifrost inline metadata", async () => {
    const options = new Map([
      ["local", parseProviderDiscoveryOptions({
        enabled: true,
        smartModelName: true,
        modelInfoFormat: ModelInfoFormat.Bifrost,
      })!],
    ])

    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{
          id: "bifrost-chat",
          context_length: 64_000,
          max_output_tokens: 8_192,
          architecture: {
            input_modalities: ["text", "image"],
          },
          supports_reasoning: true,
        }],
      }),
    })

    const inventory = await discoverInventory([{
      id: "local",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "http://127.0.0.1:1234/v1" },
    }], options, fetcher as unknown as typeof fetch)

    const model = inventory.get("local")?.get("bifrost-chat")
    expect(model).toBeDefined()
    expect(model?.limit.context).toBe(64_000)
    expect(model?.limit.output).toBe(8_192)
    expect(model?.capabilities.input).toContain("image")
    expect((model as any).reasoning).toBe(true)
  })

  it("enriches Gproxy Codex-channel models inline without a second catalog request", async () => {
    const options = new Map([
      ["local", parseProviderDiscoveryOptions({
        enabled: true,
        smartModelName: true,
        modelInfoFormat: ModelInfoFormat.Gproxy,
      })!],
    ])

    const fetcher = vi.fn(async (url: string) => {
      // The Codex channel already returns OpenAI-style inline metadata, so the
      // only request is the provider model list; no second /v1/models call.
      return {
        ok: true,
        json: async () => ({
          object: "list",
          data: [{
            id: "gpt-6-astra",
            display_name: "Astra",
            context_window: 272_000,
            max_context_window: 272_000,
            max_output_tokens: 4_000,
            input_modalities: ["text", "image"],
            supported_reasoning_levels: [{ effort: "xhigh", description: "More reasoning" }],
          }],
        }),
      } as Response
    })

    const inventory = await discoverInventory([{
      id: "local",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "http://127.0.0.1:1234/v1" },
    }], options, fetcher as unknown as typeof fetch)

    // Exactly one request total: the provider model list only.
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith("http://127.0.0.1:1234/v1/models", expect.anything())

    const model = inventory.get("local")?.get("gpt-6-astra")
    expect(model).toBeDefined()
    expect(model?.limit.context).toBe(272_000)
    expect(model?.limit.output).toBe(4_000)
    expect(model?.name).toBe("Astra")
    expect(model?.capabilities.input).toContain("image")
    expect(model?.reasoning).toBe(true)
    expect(model?.variants).toEqual([
      { id: "xhigh", settings: { reasoningEffort: "xhigh" } },
    ])
  })

  it("enriches Ollama models from /api/show after the model list is known", async () => {
    const options = new Map([
      ["local", parseProviderDiscoveryOptions({
        enabled: true,
        smartModelName: true,
        modelInfoFormat: ModelInfoFormat.Ollama,
      })!],
    ])

    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/models")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              { id: "gemma4-e2b" },
              { id: "nomic-text" },
            ],
          }),
        } as Response
      }

      const model = JSON.parse(String(init?.body)).model
      if (model === "gemma4-e2b") {
        return {
          ok: true,
          json: async () => ({
            details: { family: "gemma4" },
            parameters: "num_ctx 131072",
            model_info: {
              "general.architecture": "gemma4",
              "gemma4.context_length": 131072,
            },
            capabilities: ["completion", "vision", "tools", "thinking"],
          }),
        } as Response
      }
      return {
        ok: true,
        json: async () => ({
          parameters: "num_ctx 2048",
          capabilities: ["embedding"],
        }),
      } as Response
    })

    const inventory = await discoverInventory([{
      id: "local",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "http://127.0.0.1:11434/v1" },
    }], options, fetcher as unknown as typeof fetch)

    expect(fetcher).toHaveBeenCalledWith("http://127.0.0.1:11434/api/show", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ model: "gemma4-e2b" }),
    }))

    const models = inventory.get("local")!
    expect(models.has("nomic-text")).toBe(false)
    expect(models.get("gemma4-e2b")).toMatchObject({
      limit: { context: 131_072, output: 32_000 },
      capabilities: { input: ["text", "image"], output: ["text"] },
      reasoning: true,
    })
  })

  it("keeps default limits when every Ollama /api/show request fails", async () => {
    const options = new Map([
      ["local", parseProviderDiscoveryOptions({
        enabled: true,
        modelInfoFormat: ModelInfoFormat.Ollama,
      })!],
    ])

    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("/v1/models")) {
        return {
          ok: true,
          json: async () => ({ data: [{ id: "gemma4-e2b" }] }),
        } as Response
      }
      return {
        ok: false,
        status: 404,
        json: async () => ({}),
      } as Response
    })

    const inventory = await discoverInventory([{
      id: "local",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "http://127.0.0.1:11434/v1" },
    }], options, fetcher as unknown as typeof fetch)

    expect(inventory.get("local")?.get("gemma4-e2b")).toMatchObject({
      limit: { context: 200_000, output: 32_000 },
    })
  })

  it("queries external litellm endpoint and filters non-chat models", async () => {
    const options = new Map([
      ["local", parseProviderDiscoveryOptions({
        enabled: true,
        smartModelName: true,
        modelInfoFormat: ModelInfoFormat.LiteLLM,
        filterNonChat: true,
      })!],
    ])

    const fetcher = vi.fn(async (url: string) => {
      if (url.includes("/model/info")) {
        return {
          ok: true,
          json: async () => ({
            data: [
              { model_name: "chat-gpt", model_info: { max_tokens: 4096, max_input_tokens: 128000, mode: "chat" } },
              { model_name: "text-embed", model_info: { mode: "embedding" } },
            ],
          }),
        } as Response
      }
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: "chat-gpt" },
            { id: "text-embed" },
          ],
        }),
      } as Response
    })

    const inventory = await discoverInventory([{
      id: "local",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "http://127.0.0.1:1234/v1" },
    }], options, fetcher as unknown as typeof fetch)

    expect(fetcher).toHaveBeenCalledWith(
      "http://127.0.0.1:1234/v1/model/info",
      expect.anything()
    )
    const models = inventory.get("local")!
    expect(models.has("chat-gpt")).toBe(true)
    expect(models.has("text-embed")).toBe(false)
    expect(models.get("chat-gpt")?.limit.context).toBe(128_000)
  })

  it("composes models.dev metadata with AIProxy inline data without sharing provider credentials", async () => {
    modelsDevTestUtils.resetCache()
    const catalogFetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        openai: {
          models: {
            "gpt-6-luna": {
              id: "gpt-6-luna",
              name: "GPT-6 Luna",
              reasoning: true,
              tool_call: true,
              modalities: { input: ["text", "image"], output: ["text"] },
              limit: { context: 1_050_000, input: 922_000, output: 128_000 },
            },
          },
        },
      }),
    })
    vi.stubGlobal("fetch", catalogFetcher)

    const options = new Map([
      ["aiproxy", parseProviderDiscoveryOptions({
        enabled: true,
        smartModelName: true,
        modelInfoFormat: ModelInfoFormat.AIProxy,
      })!],
    ])
    const providerFetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          {
            id: "gpt-6-luna",
            limits: { max_input_tokens: 922_000, max_output_tokens: 128_000 },
            pricing: { input_per_1m_usd: 0.1, output_per_1m_usd: 0.5 },
            capabilities: { reasoning: true, effort_tiers: ["low", "high", "xhigh", "max"] },
          },
          {
            id: "unlisted-provider-model",
            limits: { max_input_tokens: 16_000, max_output_tokens: 4_000 },
            pricing: { input_per_1m_usd: 0, output_per_1m_usd: 0.25 },
          },
        ],
      }),
    })

    try {
      const inventory = await discoverInventory([{
        id: "aiproxy",
        package: "aisdk:@ai-sdk/openai",
        apiKey: "example-provider-key",
        settings: { baseURL: "https://aiproxy.example/api" },
      }], options, providerFetcher as unknown as typeof fetch)

      expect(catalogFetcher).toHaveBeenCalledTimes(1)
      expect(catalogFetcher.mock.calls[0]?.[1]).not.toHaveProperty("headers")
      const models = inventory.get("aiproxy")!
      expect([...models.keys()]).toEqual(["gpt-6-luna", "unlisted-provider-model"])
      expect(models.get("gpt-6-luna")).toMatchObject({
        name: "GPT-6 Luna",
        reasoning: true,
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        limit: { context: 1_050_000, input: 922_000, output: 128_000 },
        cost: [{ input: 0.1, output: 0.5 }],
        variants: [
          { id: "low", settings: { reasoningEffort: "low" } },
          { id: "high", settings: { reasoningEffort: "high" } },
          { id: "xhigh", settings: { reasoningEffort: "xhigh" } },
          { id: "max", settings: { reasoningEffort: "max" } },
        ],
      })
      expect(models.get("unlisted-provider-model")).toMatchObject({
        limit: { context: 200_000, output: 32_000 },
        cost: [{ input: 0, output: 0.25 }],
      })
    } finally {
      vi.unstubAllGlobals()
      modelsDevTestUtils.resetCache()
    }
  })

  it("keeps AIProxy inline enrichment when models.dev is unavailable", async () => {
    modelsDevTestUtils.resetCache()
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("catalog unavailable")))
    const options = new Map([
      ["aiproxy", parseProviderDiscoveryOptions({ enabled: true, modelInfoFormat: ModelInfoFormat.AIProxy })!],
    ])
    const providerFetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{
          id: "gpt-6-luna",
          pricing: { input_per_1m_usd: 0.1, output_per_1m_usd: 0.5 },
          capabilities: { reasoning: true, effort_tiers: ["xhigh", "max"] },
        }],
      }),
    })

    try {
      const inventory = await discoverInventory([{
        id: "aiproxy",
        package: "aisdk:@ai-sdk/openai",
        settings: { baseURL: "https://aiproxy.example/api" },
      }], options, providerFetcher as unknown as typeof fetch)

      expect(inventory.get("aiproxy")?.get("gpt-6-luna")).toMatchObject({
        cost: [{ input: 0.1, output: 0.5 }],
        variants: [
          { id: "xhigh", settings: { reasoningEffort: "xhigh" } },
          { id: "max", settings: { reasoningEffort: "max" } },
        ],
      })
    } finally {
      vi.unstubAllGlobals()
      modelsDevTestUtils.resetCache()
    }
  })

  it("enriches models.dev declared reasoning variants and preserves them across cache hits without network requests", async () => {
    modelsDevTestUtils.resetCache()
    const catalogCalls: string[] = []
    const catalogFetcher = vi.fn(async (url: string) => {
      catalogCalls.push(url)
      if (url === "https://models.dev/models.json") {
        return Response.json({
          "openai/gpt-6-astra": {
            id: "openai/gpt-6-astra",
            name: "GPT-6 Astra",
            reasoning: true,
          },
          "openai/gpt-simple-thinker": {
            id: "openai/gpt-simple-thinker",
            reasoning: true,
          },
        })
      }
      if (url === "https://models.dev/api.json") {
        return Response.json({
          openai: {
            models: {
              "gpt-6-astra": {
                id: "gpt-6-astra",
                reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "xhigh", "max"] }],
              },
            },
          },
        })
      }
      return new Response(null, { status: 404 })
    })
    vi.stubGlobal("fetch", catalogFetcher)

    const cache = new Map<string, unknown>()
    const storage = {
      get: vi.fn(async (key: string) => cache.get(key)),
      set: vi.fn(async (key: string, value: unknown) => { cache.set(key, value) }),
    }

    const options = new Map([
      ["openai", parseProviderDiscoveryOptions({
        enabled: true,
        smartModelName: true,
        cache: { enabled: true },
        modelInfoFormat: ModelInfoFormat.ModelsDev,
      })!],
    ])

    const providerFetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { id: "gpt-6-astra" },
          { id: "gpt-simple-thinker" },
        ],
      }),
    })

    const provider = {
      id: "openai",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "https://api.openai.com/v1" },
    }

    try {
      const first = await discoverInventory([provider], options, providerFetcher as unknown as typeof fetch, storage)
      expect(catalogCalls).toEqual(["https://models.dev/models.json", "https://models.dev/api.json"])

      const astraFirst = first.get("openai")?.get("gpt-6-astra")
      expect(astraFirst?.variants).toEqual([
        { id: "low", settings: { reasoningEffort: "low" } },
        { id: "medium", settings: { reasoningEffort: "medium" } },
        { id: "high", settings: { reasoningEffort: "high" } },
        { id: "xhigh", settings: { reasoningEffort: "xhigh" } },
        { id: "max", settings: { reasoningEffort: "max" } },
      ])
      const simpleFirst = first.get("openai")?.get("gpt-simple-thinker")
      expect(simpleFirst?.variants).toEqual([
        { id: "low", settings: { reasoningEffort: "low" } },
        { id: "medium", settings: { reasoningEffort: "medium" } },
        { id: "high", settings: { reasoningEffort: "high" } },
      ])

      // Clear in-memory catalog reader cache to simulate a fresh process run with persisted cache
      modelsDevTestUtils.resetCache()
      catalogCalls.length = 0

      const second = await discoverInventory([provider], options, providerFetcher as unknown as typeof fetch, storage)
      expect(catalogCalls).toEqual([])
      expect(providerFetcher).toHaveBeenCalledTimes(1)

      const astraSecond = second.get("openai")?.get("gpt-6-astra")
      expect(astraSecond?.variants).toEqual([
        { id: "low", settings: { reasoningEffort: "low" } },
        { id: "medium", settings: { reasoningEffort: "medium" } },
        { id: "high", settings: { reasoningEffort: "high" } },
        { id: "xhigh", settings: { reasoningEffort: "xhigh" } },
        { id: "max", settings: { reasoningEffort: "max" } },
      ])
      const simpleSecond = second.get("openai")?.get("gpt-simple-thinker")
      expect(simpleSecond?.variants).toEqual([
        { id: "low", settings: { reasoningEffort: "low" } },
        { id: "medium", settings: { reasoningEffort: "medium" } },
        { id: "high", settings: { reasoningEffort: "high" } },
      ])
    } finally {
      vi.unstubAllGlobals()
      modelsDevTestUtils.resetCache()
    }
  })

  it("prioritizes gateway provider reasoning effort declarations over upstream provider defaults", async () => {
    modelsDevTestUtils.resetCache()
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "https://models.dev/models.json") {
        return Response.json({
          "openai/gpt-6-astra": { id: "openai/gpt-6-astra", reasoning: true },
        })
      }
      if (url === "https://models.dev/api.json") {
        return Response.json({
          openai: {
            models: {
              "gpt-6-astra": {
                id: "gpt-6-astra",
                reasoning_options: [{ type: "effort", values: ["low", "medium", "high"] }],
              },
            },
          },
          openrouter: {
            models: {
              "openai/gpt-6-astra": {
                id: "openai/gpt-6-astra",
                reasoning_options: [{ type: "effort", values: ["xhigh", "max"] }],
              },
            },
          },
        })
      }
      return new Response(null, { status: 404 })
    }))

    const options = new Map([
      ["openrouter", parseProviderDiscoveryOptions({
        enabled: true,
        modelInfoFormat: ModelInfoFormat.ModelsDev,
      })!],
    ])

    const providerFetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ id: "openai/gpt-6-astra" }],
      }),
    })

    try {
      const inventory = await discoverInventory([{
        id: "openrouter",
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: "https://openrouter.ai/api/v1" },
      }], options, providerFetcher as unknown as typeof fetch)

      const model = inventory.get("openrouter")?.get("openai/gpt-6-astra")
      // Should use openrouter's declared efforts (xhigh, max), not openai's default (low, medium, high)
      expect(model?.variants).toEqual([
        { id: "xhigh", settings: { reasoningEffort: "xhigh" } },
        { id: "max", settings: { reasoningEffort: "max" } },
      ])
    } finally {
      vi.unstubAllGlobals()
      modelsDevTestUtils.resetCache()
    }
  })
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
    expect(model?.cost).toEqual([{ input: 0.3, output: 1.2, cache: { read: 0, write: 0 } }])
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
    expect(model?.cost).toEqual([{ input: 16.66669004, output: 50.00007012, cache: { read: 0, write: 0 } }])
    expect(model?.reasoning).toBe(true)
    expect(inventory.get("local")?.has("qwen/qwen-audio-3.1-tts-plus")).toBe(true)
  })
})
