export const patentImagePattern = /\[\[PATENT_IMAGE:([^\]\r\n]+)\]\]/gi;

export function splitPatentImageText(text: string) {
  return text.split(patentImagePattern).map((value, index) => ({ type: index % 2 ? "image" as const : "text" as const, value }));
}

export function findPatentImage<T>(name: string, images: T[], getName: (image: T) => string | null | undefined): T | undefined {
  const matches = images.filter(image => getName(image)?.trim().toLowerCase() === name.trim().toLowerCase());
  return matches.length === 1 ? matches[0] : undefined;
}
