require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseClaimTargets } = require("../../src/modules/report/domain/claim-targets.ts");

test("从属权利要求包含引用链的完整限定", () => {
  const result = parseClaimTargets("1. 一种装置，包括冷却板。\n2. 如权利要求1所述的装置，其中设有阀门。");
  assert.equal(result.claims.length, 2);
  assert.match(result.claims[1].text, /冷却板/);
  assert.match(result.claims[1].text, /阀门/);
});

test("多项择一、缺失和循环引用不得拼接成评价对象", () => {
  const result = parseClaimTargets("1. 一种装置。\n2. 如权利要求1或3任一项所述的装置。\n3. 如权利要求4所述的装置。\n4. 如权利要求3所述的装置。");
  assert.deepEqual(result.claims.map(item => item.claimId), ["C1"]);
  assert.equal(result.issues.length, 3);
});
