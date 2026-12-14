/** 附件封面和基本信息表中的栏目边界，不把这些元数据并入上一字段。 */
export const materialBasicInfoLabels = [
  "发明名称",
  "发明创造名称",
  "专利名称",
  "技术名称",
  "交底书标题",
  "联系人",
  "发明联系人",
  "技术联系人",
  "交底书联系人",
  "技术交底联系人",
  "撰写人",
  "申请类型",
  "专利申请类型",
  "专利类型",
  "技术领域",
  "所属技术领域",
  "发明所属领域",
  "所属领域",
  "所属单位",
  "所在单位",
  "单位名称",
  "工作单位",
  "单位",
  "所属部门",
  "部门",
  "联系电话",
  "联系电话及邮箱",
  "电话/手机",
  "电话／手机",
  "电话",
  "手机",
  "手机号码",
  "电话号码",
  "联系方式",
  "E-mail",
  "Email",
  "电子邮箱",
  "邮箱",
  "联系邮箱",
  "申请人",
  "发明人",
  "发明人姓名",
  "姓名",
  "通讯地址",
  "地址",
  "撰写日期",
  "填写日期",
] as const;

export function normalizeMaterialHeading(text: string) {
  return text
    .replace(/\s/g, "")
    .replace(/／/g, "/")
    .replace(/[‐‑–—－]/g, "-")
    .replace(/[（(][^）)]*[）)]$/, "")
    .replace(/[?？]+$/, "")
    .toLowerCase();
}

/** 清理名称字段的 INID 标记及整段重复；不删标题内部重复出现的部件或词语。 */
export function normalizeInventionName(value: string) {
  const title = value.trim().replace(/^[（(]\s*54\s*[）)]\s*/, "")
    .replace(/^(?:实用新型名称|发明名称|发明创造名称|专利名称)\s*[:：]\s*/, "").trim();
  const characters = [...title];
  const positions = characters.flatMap((character, index) => /\s/u.test(character) ? [] : [index]);
  const compact = positions.map(index => characters[index]).join("");
  for (let length = 5; length <= compact.length / 2; length++) {
    if (compact.length % length) continue;
    const part = compact.slice(0, length);
    if (part.repeat(compact.length / length) === compact)
      return characters.slice(0, positions[length - 1] + 1).join("").trim();
  }
  return title;
}
const names = new Set(materialBasicInfoLabels.map(normalizeMaterialHeading));
const scalarFields = new Set([
  "inventionName",
  "contactPerson",
  "applicationType",
  "technicalField",
]);

/** 来源可回查不等于字段边界正确；模型或本地提取的基本信息不能含其他栏目。 */
export function isCleanExtractedBasicInfo(section: string, value: string) {
  if (!scalarFields.has(section)) return true;
  for (const line of value.split(/[\r\n\t]/)) {
    const name = normalizeMaterialHeading(line.split(/[:：\t]/)[0]);
    if (names.has(name)) return false;
  }
  const compact = value.replace(/\s/g, "").replace(/／/g, "/").toLowerCase();
  for (const name of names) {
    if (compact.includes(`${name}:`) || compact.includes(`${name}：`))
      return false;
  }
  return true;
}
