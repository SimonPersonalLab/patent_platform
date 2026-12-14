import { solutionRevisions } from "@/modules/disclosure/domain/solution-revisions";

/** 修订对照：新增标绿、删除加删除线，未变动部分原样保留。 */
export function RevisionContent({
  before,
  after,
}: {
  before: string;
  after: string;
}) {
  return (
    <>
      {solutionRevisions(before, after).map((part, index) =>
        part.kind === "added" ? (
          <ins
            key={index}
            className="bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200"
          >
            {part.text}
          </ins>
        ) : part.kind === "deleted" ? (
          <del
            key={index}
            className="bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200"
          >
            {part.text}
          </del>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}
