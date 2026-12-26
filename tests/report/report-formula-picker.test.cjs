require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { ReportFormulaPicker } = require("../../src/modules/report/components/report-formula-picker.tsx");
const { featurePlanFormula } = require("../../src/modules/report/domain/report-keyword-formula.ts");

const features = ["电池", "温度", "水泵"].map((text, index) => ({ id: `F${index + 1}`, text, hierarchyLevel: "L1" }));
const plan = {
  features, targetStructure: { features }, queryScope: "L1",
  routes: [
    { id: "first", featureId: "F1", keywords: ["电池", "铅酸"], ipcCodes: [], formulaMode: "manual", formula: '"电池" AND NOT "铅酸"' },
    { id: "second", featureId: "F2", keywords: ["温度"], ipcCodes: [] },
    { id: "third", featureId: "F3", keywords: ["水泵"], ipcCodes: ["F04D"], searchMode: "keywords_ipc", formula: "修改前的旧式" },
  ],
};

function picker(context, props) {
  const state = [], confirmed = [];
  let cursor = 0;
  context.mock.method(React, "useState", initial => {
    const index = cursor++;
    if (!(index in state)) state[index] = initial;
    return [state[index], next => { state[index] = next; }];
  });
  const render = () => {
    cursor = 0;
    const dialog = ReportFormulaPicker({ ...props, disabled: false, onConfirm: formula => confirmed.push(formula) });
    const nodes = [];
    function visit(element) {
      if (!React.isValidElement(element)) return;
      nodes.push(element.props);
      React.Children.forEach(element.props.children, visit);
    }
    visit(dialog);
    return {
      dialog: dialog.props, confirmed,
      boxes: nodes.filter(node => node.type === "checkbox"),
      button: label => nodes.find(node => node.children === label),
      connector: nodes.find(node => node.value === "OR" && node.onChange),
    };
  };
  render().dialog.onOpenChange(true);
  return render;
}

test("默认全选，按原顺序用 OR 合并勾选的最新检索式，保留 NOT 和 IPC", context => {
  const view = picker(context, { plan });
  assert.deepEqual(view().boxes.map(box => box.checked), [true, true, true]);
  view().button("取消全选").onClick();
  assert.equal(view().button("确认").disabled, true);
  for (const index of [2, 0]) view().boxes[index].onChange({ target: { checked: true } });
  assert.deepEqual(view().confirmed, []);
  view().button("确认").onClick();
  assert.deepEqual(view().confirmed, ['("电池" AND NOT "铅酸") OR (("水泵") AND (F04D))']);
  assert.equal(view().dialog.open, false);
});

test("取消不带入草稿；可改用 AND，重新打开默认恢复 OR", context => {
  const view = picker(context, { plan });
  view().connector.onChange({ target: { value: "AND" } });
  view().dialog.onOpenChange(false);
  assert.deepEqual(view().confirmed, []);
  view().dialog.onOpenChange(true);
  view().button("确认").onClick();
  assert.equal(view().confirmed[0], featurePlanFormula(plan));
  view().dialog.onOpenChange(true);
  view().connector.onChange({ target: { value: "AND" } });
  view().button("确认").onClick();
  assert.equal(view().confirmed[1], featurePlanFormula(plan, "AND"));
});

test("缺失关键词的检索式不能勾选，不阻止使用其他单条检索式", context => {
  const view = picker(context, { plan: { ...plan, routes: [plan.routes[0], { ...plan.routes[1], keywords: [] }] } });
  assert.equal(view().boxes[1].disabled, true);
  assert.equal(view().boxes[1].checked, false);
  assert.equal(view().button("确认").disabled, false);
  view().button("确认").onClick();
  assert.deepEqual(view().confirmed, ['("电池" AND NOT "铅酸")']);
});

test("历史单式按当前预览原样带入，不添加额外条件", context => {
  const formula = 'TIAB=("电池" OR "电芯") AND IPC=H01M';
  const view = picker(context, { plan: null, formula });
  assert.equal(view().boxes.length, 1);
  view().button("确认").onClick();
  assert.deepEqual(view().confirmed, [formula]);
});

test("单个技术特征可选择两组关键词共同检索，保留同义词和分类范围，重新打开恢复完整检索式", context => {
  const single = { ...plan, routes: [{
    id: "one", featureId: "F1", keywords: ["移动机器人", "激光雷达", "LiDAR", "IMU", "融合定位"],
    keywordGroups: [{ keywords: ["移动机器人"], operator: "AND" },
      { keywords: ["激光雷达", "LiDAR"], operator: "OR" }],
    searchMode: "keywords_ipc", ipcCodes: ["G01S", "G01C"],
  }] };
  const view = picker(context, { plan: single });
  assert.deepEqual(view().boxes.map(box => box.checked), [true, true, true, true]);
  assert.equal(view().button("推荐组合"), undefined);
  assert.equal(view().button("激光雷达 AND IMU"), undefined);
  for (const index of [0, 3]) view().boxes[index].onChange({ target: { checked: false } });
  assert.deepEqual(view().boxes.map(box => box.checked), [false, true, true, false]);
  view().button("确认").onClick();
  assert.equal(view().confirmed[0], '((("激光雷达" OR "LiDAR") AND "IMU") AND (G01S OR G01C))');
  view().dialog.onOpenChange(true);
  view().button("确认").onClick();
  assert.equal(view().confirmed[1], featurePlanFormula(single));
});

test("不拆分包含 NOT 的手动检索式", context => {
  const single = { ...plan, routes: [{ ...plan.routes[0], keywords: ["锂电池", "散热", "铅酸"],
    formula: '("锂电池" OR "散热") AND NOT "铅酸"' }] };
  const view = picker(context, { plan: single });
  assert.equal(view().boxes.length, 1);
  view().button("确认").onClick();
  assert.equal(view().confirmed[0], featurePlanFormula(single));
});
