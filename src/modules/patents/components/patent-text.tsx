import type { ReactNode } from "react";
import {
  clipPatentDisplayParts,
  parsePatentDisplayText,
  type PatentDisplayPart,
} from "../domain/patent-display-text";

function renderParts(parts: PatentDisplayPart[]): ReactNode {
  return parts.map((part, index) =>
    typeof part === "string" ? (
      part
    ) : part.type === "sub" ? (
      <sub key={index}>{renderParts(part.children)}</sub>
    ) : (
      <sup key={index}>{renderParts(part.children)}</sup>
    ),
  );
}

export function PatentText({
  children,
  maxLength,
}: {
  children: string;
  maxLength?: number;
}) {
  const parts = parsePatentDisplayText(children);
  const visible =
    maxLength === undefined
      ? { parts, truncated: false }
      : clipPatentDisplayParts(parts, maxLength);
  return (
    <>
      {renderParts(visible.parts)}
      {visible.truncated ? "…" : ""}
    </>
  );
}
