import { figureCaption, normalizeFigureName } from "@/modules/disclosure/domain/figure-names";
import {
  imageTextOffset,
  inlineBodyWithoutDuplicateCaptions,
} from "@/modules/disclosure/domain/inline-image-layout";
import {
  sectionKeys,
  sectionLabels,
  type DisclosureTask,
  type SectionKey,
} from "@/modules/disclosure/contracts";
import { DisclosureSectionTables } from "../disclosure-section-tables";

/** 交底书成稿预览：正文内联插图，附图说明不重复渲染。 */
export function DocumentPreview({ task }: { task: DisclosureTask | null }) {
  if (!task) return null;
  const previewImage = (index: number) => {
    const image = task.state.images[index];
    return (
      <figure key={image.id} className="my-3">
        <img
          src={`/api/agent/disclosures/${task.id}/assets/${image.id}`}
          alt={normalizeFigureName(image.caption) || `图${index + 1}`}
          className="mx-auto max-h-80 max-w-full object-contain"
        />
        <figcaption className="mt-2 text-center text-xs text-muted-foreground">
          {figureCaption(index, image.caption)}
        </figcaption>
      </figure>
    );
  };
  const inlinePreview = (section: SectionKey) => {
    const images = task.state.images.filter(
      (image) => (image.section || "technicalSolution") === section,
    );
    const prepared = inlineBodyWithoutDuplicateCaptions(
      task.state.sections[section],
      images,
    );
    const text = prepared.text;
    let start = 0;
    const parts = prepared.images
      .map((image) => {
        const index = task.state.images.findIndex((item) => item.id === image.id);
        return { index, offset: imageTextOffset(image, index, text) };
      })
      .sort((a, b) => a.offset - b.offset)
      .map((item) => {
        const fragment = text.slice(start, item.offset);
        start = item.offset;
        return (
          <div key={task.state.images[item.index].id}>
            <p className="whitespace-pre-wrap break-words text-sm leading-7">
              {fragment}
            </p>
            {previewImage(item.index)}
          </div>
        );
      });
    return (
      <>
        {parts}
        <p className="whitespace-pre-wrap break-words text-sm leading-7">
          {text.slice(start)}
        </p>
      </>
    );
  };
  return (
    <article
      className="space-y-6 rounded-xl border bg-card p-4 sm:p-6"
      aria-label="交底书文档预览"
    >
      {sectionKeys.map((field) => (
        <section key={field}>
          <h3 className="mb-2 text-sm font-semibold">{sectionLabels[field]}</h3>
          {["technicalSolution", "techBackground"].includes(field) ? (
            inlinePreview(field)
          ) : (
            <p className="whitespace-pre-wrap break-words text-sm leading-7">
              {
                inlineBodyWithoutDuplicateCaptions(
                  task.state.sections[field],
                  task.state.images,
                ).text
              }
            </p>
          )}
          <DisclosureSectionTables state={task.state} section={field} />
        </section>
      ))}
      {!!task.state.keywords?.length && (
        <section>
          <h3 className="mb-2 text-sm font-semibold">关键术语释义</h3>
          <dl className="space-y-2 text-sm leading-6">
            {task.state.keywords.map((item, index) => (
              <div key={index}>
                <dt className="font-medium">{item.term}</dt>
                <dd>{item.definition}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </article>
  );
}
