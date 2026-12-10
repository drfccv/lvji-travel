import assert from "node:assert/strict";
import test from "node:test";
import { buildBudgetGuidance } from "../lib/ai/budget-guidance.ts";

test("budget guidance changes choices for a high CNY budget", () => {
  const guidance = buildBudgetGuidance({
    budgetTotal: 20000,
    currency: "CNY",
    dayCount: 4,
    travelers: 2,
  });
  assert.match(guidance, /高品质型/);
  assert.match(guidance, /高档或特色酒店/);
  assert.match(guidance, /人均每天约 2,500 CNY/);
});

test("budget guidance favors value choices for a low CNY budget", () => {
  const guidance = buildBudgetGuidance({
    budgetTotal: 2400,
    currency: "CNY",
    dayCount: 3,
    travelers: 2,
  });
  assert.match(guidance, /经济型/);
  assert.match(guidance, /公共交通/);
  assert.match(guidance, /人均每天约 400 CNY/);
});

test("reserve and total targets use one consistent accounting", () => {
  const guidance = buildBudgetGuidance({
    budgetTotal: 10000,
    currency: "CNY",
    dayCount: 5,
    travelers: 2,
  });
  // 机动金单独保留；项目花费 80%–90%；总额 = 项目 + 机动金 ≤ 100%。
  assert.match(guidance, /10% 作为机动金（单独保留，不计入项目花费）/);
  assert.match(guidance, /项目花费合计控制在总预算的 80%–90%/);
  assert.match(guidance, /预计总额（项目花费 \+ 机动金）/);
  assert.match(guidance, /不得超过总预算的 100%/);
  // 旧的矛盾口径（总额 80%–100% 且未说明是否含机动金）不得回潮。
  assert.doesNotMatch(guidance, /80%–100%/);
});
