"use client";
import { imageDetectionFeedback } from "@/modules/disclosure/domain/image-detection-feedback";

import React from "react";
import { useDisclosureContext } from "../context";

export function Step5Preview() {
  const {
    inventionName,
    contactPerson,
    applicationType,
    technicalField,
    techBackground,
    contentBlocks,
    keywords,
    beneficialEffects,
    protectionPoints,
  } = useDisclosureContext();

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-border bg-card p-6">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-xl font-semibold text-foreground">
            专利交底书预览
          </h2>
        </div>

        <div className="space-y-6">
          <div className="rounded-lg border border-border bg-background p-4">
            <h3 className="mb-3 font-semibold text-foreground">一、基本信息</h3>
            <div className="space-y-2 text-sm">
              <p>
                <span className="text-muted-foreground">发明名称：</span>
                {inventionName}
              </p>
              <p>
                <span className="text-muted-foreground">联系人：</span>
                {contactPerson}
              </p>
              <p>
                <span className="text-muted-foreground">申请类型：</span>
                {applicationType}
              </p>
              <p>
                <span className="text-muted-foreground">技术领域：</span>
                本发明创造技术方案所属技术领域为{technicalField}
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-background p-4">
            <h3 className="mb-3 font-semibold text-foreground">
              二、本发明技术背景
            </h3>
            <div className="whitespace-pre-wrap text-sm text-foreground">
              {techBackground}
            </div>
          </div>

          <div className="rounded-lg border border-border bg-background p-4">
            <h3 className="mb-3 font-semibold text-foreground">
              三、本发明的技术方案
            </h3>
            <div className="space-y-4">
              {contentBlocks.map((block, index) => (
                <div key={block.id}>
                  {block.type === "text" ? (
                    <div className="whitespace-pre-wrap text-sm text-foreground">
                      {block.content}
                    </div>
                  ) : block.imageUrl ? (
                    <div className="space-y-4">
                      {/* eslint-disable-next-line @next/next/no-img-element -- 直接预览用户选择的图片，保持原图尺寸和本地地址。 */}
                      <img
                        src={block.imageUrl || "/placeholder.svg"}
                        alt={block.content}
                        className="max-h-64 rounded-lg object-contain"
                      />
                      <p className="text-sm text-muted-foreground">
                        图 {index + 1}：{block.content}
                      </p>

                      {/* 预览中的检测结果 */}
                      {block.detectionResult && (
                        <div
                          className={
                            block.detectionResult.pass
                              ? "rounded-lg border border-green-200 bg-green-50 p-3"
                              : "rounded-lg border border-red-200 bg-red-50 p-3"
                          }
                        >
                          <div className="flex items-center gap-2 mb-1">
                            <span
                              className={`h-2 w-2 rounded-full ${block.detectionResult.pass ? "bg-green-500" : "bg-red-500"}`}
                            ></span>
                            <span className="text-sm font-medium">
                              图片检测：
                              {block.detectionResult.pass
                                ? "✓ 符合要求"
                                : "✗ 不符合要求"}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {imageDetectionFeedback(
                              block.detectionResult.reason,
                            )}
                          </p>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>

            {keywords.length > 0 && (
              <div className="mt-6">
                <h4 className="mb-2 text-sm font-medium text-foreground">
                  关键词表
                </h4>
                <div className="overflow-hidden rounded border border-border">
                  <table className="w-full text-sm">
                    <thead className="bg-accent/50">
                      <tr>
                        <th className="border-b border-border px-3 py-1.5 text-left font-medium">
                          术语
                        </th>
                        <th className="border-b border-border px-3 py-1.5 text-left font-medium">
                          释义
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {keywords.map((kw, index) => (
                        <tr key={index} className="border-b border-border">
                          <td className="px-3 py-1.5">{kw.term}</td>
                          <td className="px-3 py-1.5 text-muted-foreground">
                            {kw.definition}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-border bg-background p-4">
            <h3 className="mb-3 font-semibold text-foreground">
              四、本发明技术方案带来的有益效果
            </h3>
            <div className="whitespace-pre-wrap text-sm text-foreground">
              {beneficialEffects}
            </div>
          </div>

          <div className="rounded-lg border border-border bg-background p-4">
            <h3 className="mb-3 font-semibold text-foreground">
              五、本发明的技术关键点和欲保护点
            </h3>
            <div className="whitespace-pre-wrap text-sm text-foreground">
              {protectionPoints}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
