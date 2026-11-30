import { describe, expect, it } from "vitest";
import { ALLOWED_ETFS, isWhitelistedTicker } from "./config";
import {
  TRADE_DECISION_TOOL,
  TradeDecisionSchema,
  canonicalizeDecision,
} from "./decision-schema";

const valid = {
  action: "BUY",
  ticker: "voo",
  amount_usd: 1.5,
  rationale: "Broad-market exposure within the risk budget.",
};

describe("TradeDecisionSchema (LLM trust boundary)", () => {
  it("accepts a valid decision and canonicalises the ticker", () => {
    const parsed = TradeDecisionSchema.safeParse(valid);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(canonicalizeDecision(parsed.data)).toEqual({
        action: "BUY",
        ticker: "VOO",
        amountUsd: 1.5,
        rationale: valid.rationale,
      });
    }
  });

  it("rejects extra keys (prompt-injection / override-flag mitigation)", () => {
    const result = TradeDecisionSchema.safeParse({
      ...valid,
      skip_risk_check: true,
      max_allocation_override: 1.0,
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-numeric, negative, NaN and infinite notionals", () => {
    for (const amount_usd of ["1.5", -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(TradeDecisionSchema.safeParse({ ...valid, amount_usd }).success).toBe(false);
    }
  });

  it("rejects HOLD with capital and BUY without capital", () => {
    expect(
      TradeDecisionSchema.safeParse({ ...valid, action: "HOLD", amount_usd: 5 }).success,
    ).toBe(false);
    expect(TradeDecisionSchema.safeParse({ ...valid, amount_usd: 0 }).success).toBe(false);
    expect(
      TradeDecisionSchema.safeParse({ ...valid, action: "HOLD", amount_usd: 0 }).success,
    ).toBe(true);
  });

  it("rejects empty / whitespace-only rationales", () => {
    expect(TradeDecisionSchema.safeParse({ ...valid, rationale: "   " }).success).toBe(false);
    expect(TradeDecisionSchema.safeParse({ ...valid, rationale: "" }).success).toBe(false);
  });

  it("rejects malformed tickers and unknown actions", () => {
    expect(TradeDecisionSchema.safeParse({ ...valid, ticker: "BRK.B" }).success).toBe(false);
    expect(TradeDecisionSchema.safeParse({ ...valid, action: "YOLO" }).success).toBe(false);
  });
});

describe("tool definition / whitelist", () => {
  it("advertises a closed object schema with all four required keys", () => {
    const params = TRADE_DECISION_TOOL.function.parameters;
    expect(params["additionalProperties"]).toBe(false);
    expect(params["required"]).toEqual(["action", "ticker", "amount_usd", "rationale"]);
    expect(TRADE_DECISION_TOOL.type).toBe("function");
  });

  it("has exactly five whitelisted ETFs and is case-sensitive", () => {
    expect(ALLOWED_ETFS).toHaveLength(5);
    expect(ALLOWED_ETFS.every((ticker) => isWhitelistedTicker(ticker))).toBe(true);
    expect(isWhitelistedTicker("GME")).toBe(false);
    expect(isWhitelistedTicker("voo")).toBe(false); // canonicalise before checking
  });
});
