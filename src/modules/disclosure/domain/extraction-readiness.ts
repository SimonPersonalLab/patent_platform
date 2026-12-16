import type { DisclosureState, MaterialTarget, SectionKey } from '../contracts';
export type ExtractionProgress={status:string;progress?:{phase:string;targets?:MaterialTarget[]}}|null|undefined;
export function isExtractionPending(job: ExtractionProgress) {
  return job?.status === 'pending' || job?.status === 'running';
}

export function extractionSectionReady(state:DisclosureState,section:SectionKey,job:ExtractionProgress) {
  if(!job || !isExtractionPending(job)) return true;
  if(job.progress?.targets) return !job.progress.targets.includes(section);
  // 后台任务在基本信息阶段提交后才创建；缺失联系人等字段也应允许用户补填。
  if(['inventionName','contactPerson','technicalField','applicationType'].includes(section)) return true;
  if(job.progress?.phase==='visual') return true;
  return !!state.sections[section].trim() || state.sources.some(source=>source.label===`用户编辑：${section}`);
}
export function extractionStepReady(state:DisclosureState,step:number,job:ExtractionProgress) {
  const sections:SectionKey[][]=[['inventionName','contactPerson','technicalField','applicationType'],['techBackground'],['technicalSolution'],['beneficialEffects','protectionPoints']];
  if(step===4) return !isExtractionPending(job);
  // 同一步中未勾选的字段仍可输入和保存。
  if(job?.progress?.targets) return (sections[step]||[]).some(section=>extractionSectionReady(state,section,job));
  return (sections[step]||[]).every(section=>extractionSectionReady(state,section,job));
}
