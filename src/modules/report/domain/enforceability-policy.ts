import { z } from "zod";

export const ENFORCEABILITY_RULE_VERSION = "2026-11-04-v1";
export const enforceabilityFactTypes = [
  "VEHICLE_STRUCTURE",
  "DRIVER_PERCEIVABLE_CONTROL",
  "AUTO_PARKING_OR_AVOIDANCE",
  "TEST_REQUIRED_CONTROL",
  "PROCESS_TOOLING",
  "ISLAND_FACTORY",
  "DESIGN_METHOD",
  "OFF_VEHICLE_TEST_CALIBRATION",
  "FACTORY_ONLY",
  "TECHNICAL_PUBLICITY",
  "FUNCTION_ONLY_PUBLICITY",
  "OTHER",
] as const;
export const enforceabilityModelSchema = z.object({
  units: z
    .array(
      z.object({
        featureId: z.string().min(1),
        uncertain: z.boolean(),
        facts: z
          .array(
            z.object({
              type: z.enum(enforceabilityFactTypes),
              sourceId: z.string(),
              quote: z.string().trim().min(1).max(1500),
            }),
          )
          .min(1)
          .max(12),
      }),
    )
    .min(1)
    .max(200),
});
export const enforceabilityAssessmentSchema = z.object({
  ruleVersion: z.string(),
  sourceHash: z.string(),
  status: z.enum(["ASSESSED", "REVIEW_REQUIRED"]),
  value: z.enum(["高", "低", "无", "待复核"]),
  reason: z.string(),
  units: z.array(
    z.object({
      featureId: z.string(),
      value: z.enum(["高", "低", "无", "待复核"]),
      rule: z.string(),
      evidence: z.array(
        z.object({
          type: z.enum(enforceabilityFactTypes),
          sourceId: z.string(),
          quote: z.string(),
        }),
      ),
    }),
  ),
});
export type EnforceabilityAssessment = z.infer<
  typeof enforceabilityAssessmentSchema
>;
const normalize = (text: string) =>
  text.normalize("NFKC").replace(/\s/g, "").toLowerCase();

export const enforceabilityRules = `只判断待保护的技术方案，不以背景技术、对比专利或宣传口号代替本方案。逐项识别事实，不自行给等级。
高：1.搭载在最终车辆上的结构类方案（VEHICLE_STRUCTURE）；2.驾驶员操作车辆时能够感受到的控制类/电学方案（DRIVER_PERCEIVABLE_CONTROL）；智驾网联中实际用于车辆的自动泊车、避障等自动控制方法为AUTO_PARKING_OR_AVOIDANCE。
低：1.仅通过测试才能获取的控制类/电学方案（含电路，TEST_REQUIRED_CONTROL）；2.原属无维权性但涉及行业热门宣传点或公司宣传点的技术方案（TECHNICAL_PUBLICITY）；宣传仅涉及功能、不涉及技术时为FUNCTION_ONLY_PUBLICITY，不能触发该例外；3.有明确技术依据且不属于高或无的其他方案（OTHER）。
无：工艺工装PROCESS_TOOLING（岛式工厂ISLAND_FACTORY除外）；设计方法DESIGN_METHOD；不体现在最终车辆上的试验、测试、标定方法OFF_VEHICLE_TEST_CALIBRATION；其他仅厂内使用的装置或方法FACTORY_ONLY。
岛式工厂不能因工艺工装、厂内使用直接归无，也不因此自动归高；按其他规则判断，若不属于高或其他无类条件则为OTHER。
“仅通过测试才能检测到的车载控制技术”与“不体现在最终车辆上的测试方法”不同，前者低、后者无。搭载实车的电路不自动是结构类高，仍应判断控制/电学效果能否直接感知。
不能因为是热门领域就假定属于宣传点：TECHNICAL_PUBLICITY需有材料明确的技术宣传依据或提供的宣传点配置；不得编造公司宣传政策。FUNCTION_ONLY_PUBLICITY不构成升为低的依据。
仅为仿真或设计流程的泊车/避障设计方法不因出现泊车、避障字样归高。必须理解实际方案。
每个输入featureId必须且仅返回一项；facts列出适用事实，每项引用sources中真实sourceId及连续原文quote，不能引用背景或不同特征内容；无法确定则uncertain=true，不猜测。`;

export function pendingEnforceability(
  sourceHash: string,
  reason = "技术使用场景或识别依据不足，维权性待系统复核。",
): EnforceabilityAssessment {
  return {
    ruleVersion: ENFORCEABILITY_RULE_VERSION,
    sourceHash,
    status: "REVIEW_REQUIRED",
    value: "待复核",
    reason,
    units: [],
  };
}

export function evaluateEnforceability(
  output: z.infer<typeof enforceabilityModelSchema>,
  sources: Array<{ id: string; text: string }>,
  featureIds: string[],
  sourceHash: string,
  publicityTopics: string[] = [],
): EnforceabilityAssessment {
  if (
    output.units.length !== featureIds.length ||
    new Set(output.units.map((u) => u.featureId)).size !== featureIds.length ||
    output.units.some((u) => !featureIds.includes(u.featureId))
  )
    return pendingEnforceability(
      sourceHash,
      "维权性判断未覆盖全部待评价技术内容，需复核。",
    );
  const units = output.units.map((unit) => {
    const issue = (rule: string) => ({
      featureId: unit.featureId,
      value: "待复核" as const,
      rule,
      evidence: unit.facts,
    });
    if (
      unit.uncertain ||
      unit.facts.some((f) => {
        const source = sources.find((s) => s.id === f.sourceId);
        return !source || !normalize(source.text).includes(normalize(f.quote));
      })
    )
      return issue("使用场景不明确或引用无法回查。");
    const facts = new Set(unit.facts.map((f) => f.type));
    const high = [
      "VEHICLE_STRUCTURE",
      "DRIVER_PERCEIVABLE_CONTROL",
      "AUTO_PARKING_OR_AVOIDANCE",
    ].some((t) => facts.has(t as (typeof enforceabilityFactTypes)[number]));
    const none =
      facts.has("DESIGN_METHOD") ||
      facts.has("OFF_VEHICLE_TEST_CALIBRATION") ||
      (!facts.has("ISLAND_FACTORY") &&
        (facts.has("PROCESS_TOOLING") || facts.has("FACTORY_ONLY")));
    if (high && (none || facts.has("TEST_REQUIRED_CONTROL")))
      return issue("同一技术内容的车载可感知性与仅测试/厂内场景存在冲突。");
    if (high)
      return {
        featureId: unit.featureId,
        value: "高" as const,
        rule: facts.has("AUTO_PARKING_OR_AVOIDANCE")
          ? "实车自动泊车、避障等自动控制方法，维权性高。"
          : facts.has("VEHICLE_STRUCTURE")
            ? "搭载在最终车辆上的结构类方案，维权性高。"
            : "驾驶员操作车辆时能够感知的控制类/电学方案，维权性高。",
        evidence: unit.facts,
      };
    if (none) {
      if (
        facts.has("TECHNICAL_PUBLICITY") &&
        !facts.has("FUNCTION_ONLY_PUBLICITY")
      ) {
        const publicity = unit.facts.filter(
          (f) => f.type === "TECHNICAL_PUBLICITY",
        );
        if (
          !publicity.every(
            (f) =>
              /宣传|推广|卖点|热点|行业热门/.test(f.quote) ||
              publicityTopics.some((topic) =>
                normalize(f.quote).includes(normalize(topic)),
              ),
          )
        )
          return issue("宣传点例外缺少明确的技术宣传依据。");
        return {
          featureId: unit.featureId,
          value: "低" as const,
          rule: "原属无维权性，但有技术内容的行业/公司宣传点依据，按例外判低。",
          evidence: unit.facts,
        };
      }
      return {
        featureId: unit.featureId,
        value: "无" as const,
        rule: "属于设计方法、非最终车辆测试标定或仅厂内使用的工艺工装/装置方法。",
        evidence: unit.facts,
      };
    }
    if (
      !facts.has("TEST_REQUIRED_CONTROL") &&
      !facts.has("ISLAND_FACTORY") &&
      !facts.has("OTHER")
    )
      return issue("未识别到足以适用评级规则的技术使用场景。");
    return {
      featureId: unit.featureId,
      value: "低" as const,
      rule: facts.has("TEST_REQUIRED_CONTROL")
        ? "仅通过测试才能获取的控制类/电学方案，维权性低。"
        : facts.has("ISLAND_FACTORY")
          ? "岛式工厂适用工艺工装例外，未满足高或其他无类条件，判低。"
          : "不属于高或无的其他技术方案，按规则判低。",
      evidence: unit.facts,
    };
  });
  const value = units.some((u) => u.value === "待复核")
    ? "待复核"
    : units.some((u) => u.value === "高")
      ? "高"
      : units.some((u) => u.value === "低")
        ? "低"
        : "无";
  const reason =
    value === "待复核"
      ? units.find((u) => u.value === "待复核")!.rule
      : units.find((u) => u.value === value)!.rule;
  return {
    ruleVersion: ENFORCEABILITY_RULE_VERSION,
    sourceHash,
    status: value === "待复核" ? "REVIEW_REQUIRED" : "ASSESSED",
    value,
    reason,
    units,
  };
}
