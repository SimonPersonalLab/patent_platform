import { figureCaption, normalizeFigureName } from "@/modules/disclosure/domain/figure-names";
import { inlineSection } from "@/modules/disclosure/domain/inline-image-layout";
import {
  sectionKeys,
  sectionLabels,
  type DisclosureTask,
  type SectionKey,
} from "@/modules/disclosure/contracts";
import { MaterialTable } from "../disclosure-section-tables";

/** 交底书成稿预览：正文内联插图，附图说明不重复渲染。 */
export function DocumentPreview({ task }: { task: DisclosureTask | null }) {
  if (!task) return null;
  const previewImage = (index: number) => {
    const image = task.state.images[index];
    return (
      <figure key={image.id} className="my-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- 附件由浏览器携带当前会话凭据直接加载。 */}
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
    const { text, items } = inlineSection(task.state, section);
    let start = 0;
    const parts = items.map((item) => {
      const fragment = text.slice(start, item.offset);
      start = item.offset;
      return (
        <div key={"table" in item ? item.table.id : task.state.images[item.index].id}>
          <p className="whitespace-pre-wrap break-words text-sm leading-7">{fragment}</p>
          {"table" in item ? <MaterialTable table={item.table} /> : previewImage(item.index)}
        </div>
      );
    });
    return (
      <>
        {parts}
        <p className="whitespace-pre-wrap break-words text-sm leading-7">{text.slice(start)}</p>
      </>
    );
  };
  return (
    <article className="space-y-6 rounded-xl border bg-card p-4 sm:p-6" aria-label="交底书文档预览">
      {sectionKeys.map((field) => (
        <section key={field}>
          <h3 className="mb-2 text-sm font-semibold">{sectionLabels[field]}</h3>
          {inlinePreview(field)}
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
