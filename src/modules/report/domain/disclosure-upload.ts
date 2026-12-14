/** 点击选择和拖放共用的交底书文件校验。 */
export function validateDisclosureUpload(file: { name: string; size: number }): string | null {
  if (!/\.(doc|docx|pdf|txt)$/i.test(file.name)) return "请上传 DOC、DOCX、PDF 或 TXT 格式的专利交底书。";
  if (!file.size) return "交底书文件为空，请选择包含技术方案的文件。";
  if (file.size > 10 * 1024 * 1024) return "交底书超过 10 MB，请压缩文件后重新上传。";
  return null;
}
