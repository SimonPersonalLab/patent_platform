export type IpcMeanings = {
  descriptions: Record<string, string>;
  /** 按从部到直接上级的顺序排列，不包含所查询的分类号。 */
  ancestors: Record<string, { code: string; description: string }[]>;
};
