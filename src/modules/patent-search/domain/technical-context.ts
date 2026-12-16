/** 技术对象在分类标题中常用的表述，仅用于领域佐证，不能当作同义词自动检索。 */
const objectVocabulary: [RegExp, string[]][] = [
  [/服务器|计算机|处理器|数据中心|电脑|\b(?:cpu|gpu)\b/i, ["计算机", "数据处理", "电设备", "电子设备"]],
  [/动力电池|电池模组|电池包|锂电池|锂离子电池|充电电池/, ["电池组", "二次电池"]],
  [/光伏|太阳能电池/, ["光伏模块", "光伏电池", "太阳能电池"]],
  [/换热器|换热设备|热交换器/, ["热交换装置", "热交换器"]],
  [/激光雷达|\blidar\b/i, ["光波", "激光", "光学"]],
  [/人脸|面部识别|刷脸/, ["面部", "人脸", "生物特征"]],
];

export function technicalContext(text: string) {
  return objectVocabulary.flatMap(([pattern, titles]) => pattern.test(text) ? titles : []);
}
