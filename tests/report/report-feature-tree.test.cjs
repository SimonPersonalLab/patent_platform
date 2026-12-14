require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildFeatureTree, formatFeatureReferences } = require("../../src/modules/report/domain/feature-tree.ts");

test("展示编号跟随父子层级，保留原始编号并收纳孤立和历史特征", () => {
  const features = ["F9", "F2", "F5", "F7", "F8"].map(id => ({ id, text: id }));
  const plan = { features, routes: features.map(feature => ({ id: `route-${feature.id}`, featureId: feature.id })), targetStructure: { features: [
    { id: "F9", hierarchyLevel: "L2", parentFeatureId: "F5" },
    { id: "F2", hierarchyLevel: "L1" },
    { id: "F5", hierarchyLevel: "L1" },
    { id: "F7", hierarchyLevel: "L2", parentFeatureId: "missing" },
  ] } };
  const tree = buildFeatureTree(plan);
  assert.deepEqual(tree.roots.map(root => root.displayId), ["L1-01", "L1-02"]);
  assert.equal(tree.roots[1].children[0].displayId, "L2-02-01");
  assert.equal(tree.roots[1].children[0].feature.id, "F9");
  assert.equal(tree.roots[1].children[0].route.id, "route-F9");
  assert.deepEqual(tree.unassigned.map(item => item.feature.id), ["F7", "F8"]);
  assert.deepEqual(tree.unassigned.map(item => item.displayId), ["待分层-01", "待分层-02"]);
  assert.equal(tree.displayIds.get("F9"), "L2-02-01");
  assert.equal(formatFeatureReferences("F2 → F9；F5：待核对", tree.displayIds), "L1-01 → L2-02-01；L1-02：待核对");
  const changed = buildFeatureTree({ ...plan, features: plan.features.filter(feature => feature.id !== "F2") });
  assert.equal(changed.displayIds.get("F5"), "L1-01");
  assert.equal(changed.displayIds.get("F9"), "L2-01-01");
  assert.equal(plan.features[0].id, "F9");
});
