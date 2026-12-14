"use client";

import { useState } from "react";
import { AlertMessage } from "@/shared/ui/alert";

type ImageItem = {
  id: string;
  label: string;
  category: string;
  rotation: number;
};

export function PatentImageGallery({
  patentId,
  images,
}: {
  patentId: string;
  images: ImageItem[];
}) {
  const [failed, setFailed] = useState<string[]>([]);
  return (
    <div className="mt-5 grid gap-5 sm:grid-cols-2">
      {images.map((image) => {
        const src = `/api/patents/${encodeURIComponent(patentId)}/images/${encodeURIComponent(image.id)}`;
        return (
          <figure
            key={image.id}
            className="overflow-hidden rounded-2xl border bg-card/80 p-4 shadow-sm"
          >
            {failed.includes(image.id) ? (
              <div className="flex h-64 items-center justify-center">
                <AlertMessage tone="error">图片暂时无法加载，请刷新重试。</AlertMessage>
              </div>
            ) : (
              <a
                href={src}
                target="_blank"
                rel="noopener noreferrer"
                className="block rounded-lg bg-white p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`${image.label}，在新窗口查看原图`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={src}
                  alt={image.label}
                  loading="lazy"
                  onError={() => setFailed((current) => [...current, image.id])}
                  style={{ transform: `rotate(${image.rotation}deg)` }}
                  className="h-72 w-full object-contain p-8"
                />
              </a>
            )}
            <figcaption className="mt-3 flex items-center justify-between gap-2 text-sm font-medium">
              <span>{image.label}</span>
              {image.category && (
                <span className="text-xs text-muted-foreground">
                  {image.category}
                </span>
              )}
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}
