import { z } from "zod";

export const feedbackSchema = z.object({
  category: z.enum(["bug", "result", "suggestion", "other"]),
  content: z.string().trim().min(5, "请至少填写 5 个字").max(5000),
  page: z
    .string()
    .max(300)
    .regex(/^\/[a-zA-Z0-9/_-]*$/),
  module: z.string().trim().min(1).max(40),
});

export const MAX_FEEDBACK_IMAGES = 3;
export const MAX_FEEDBACK_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FEEDBACK_REQUEST_BYTES = 16 * 1024 * 1024;

export function detectFeedbackImageType(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 24 &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)
  )
    return "image/png";
  if (
    bytes.length >= 4 &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255
  )
    return "image/jpeg";
  if (
    bytes.length >= 16 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  )
    return "image/webp";
  return null;
}
