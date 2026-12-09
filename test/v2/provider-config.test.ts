import { describe, expect, it } from "vitest"
import { parseProviderDiscoveryOptions } from "../../src/v2/provider-config.js"

describe("V2 provider discovery option parsing", () => {
  it("normalizes configured reasoning efforts", () => {
    const options = parseProviderDiscoveryOptions({
      enabled: true,
      reasoningEfforts: [" low ", "low", 42, "", "xhigh"],
    })!
    expect(options.reasoningEfforts).toEqual(["low", "xhigh"])
  })

  it("leaves reasoningEfforts undefined when absent or invalid", () => {
    expect(parseProviderDiscoveryOptions({ enabled: true })!.reasoningEfforts).toBeUndefined()
    expect(parseProviderDiscoveryOptions({ enabled: true, reasoningEfforts: "low" })!.reasoningEfforts).toBeUndefined()
    expect(parseProviderDiscoveryOptions({ enabled: true, reasoningEfforts: ["", 42] })!.reasoningEfforts).toBeUndefined()
  })
})