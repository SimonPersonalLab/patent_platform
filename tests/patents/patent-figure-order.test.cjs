require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sortPatentDrawings } = require("../../src/modules/patents/server/figure-order.ts");

test("说明书附图按数字图号排序，其余图片及无法识别图号保持相对顺序", () => {
  const figure = (id, figure_label, image_role = "drawing", is_abstract = false) => ({ id, figure_label, image_role, is_abstract });
  const items = [figure("cover", null, "abstract", true), figure("4", "图4"), figure("10", "图10"), figure("inline", null, "inline"), figure("unknown1", null), figure("2", "图2"), figure("unknown2", "附图"), figure("2b", "图2")];
  assert.deepEqual(sortPatentDrawings(items).map(x => x.id), ["cover", "2", "2b", "inline", "4", "10", "unknown1", "unknown2"]);
  assert.equal(items[1].id, "4");
});
