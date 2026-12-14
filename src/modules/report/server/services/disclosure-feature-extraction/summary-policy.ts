/** 标记可能需要精简的表达，交由模型对照原文判断哪些限定应保留。 */
export function technicalSummaryIssues(text: string, hierarchyLevel?: string): string[] {
  const issues: string[] = [];
  if ([...text].length > 100)
    issues.push("描述较长，请检查是否可精简，并保留决定比对结果的技术限定");
  // 检查常见设备规格，不把 3D、5G、ResNet50 等技术名称当成参数。
  if (/\d+(?:\.\d+)?\s*(?:fps\b|Hz\b|kHz\b|MHz\b|GHz\b|℃|°|毫秒|秒|分钟|厘米|毫米|米(?:范围|探测|距离|内|外|处|停留)|[g](?![A-Za-z])|[pP](?=分辨率))/u.test(text))
    issues.push("描述含设备规格或数值，请核对其适用范围，核心限定保留在正文，附加规格可记录到技术详情");
  if (/^(?:智能识别技术|多模态分析技术|自动控制技术|异常检测技术|数据采集|数据处理)[。.]?$/u.test(text.trim()))
    issues.push(hierarchyLevel === "L1"
      ? "描述过于宽泛，请根据原文明确技术对象与相对独立的技术任务，不得补造技术路线"
      : "描述过于宽泛，请根据原文明确技术对象、具体手段及作用机制，不得补造算法或原理");
  if (hierarchyLevel === "L1") {
    const clauses = text.split(/[，；：。;:]/u).filter(part => part.trim());
    const details = text.match(/设置于|设于|内设|设置|固定|连接|嵌合|衔接|容置|构造|成型|装配|布置|形成|出光|折射|射出|转动/g) || [];
    if (/[：:]/u.test(text) && clauses.length >= 3 || clauses.length >= 3 && details.length >= 3)
      issues.push("一级特征可能逐项复述了位置、装配或实现过程，请检查是否可精简，并保留组成同一机制的关键关系");
  }
  return issues;
}
