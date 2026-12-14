/** 详情返回地址必须指向检索工作台，不能沿用内嵌检索时的问答首页地址。 */
export function patentSearchReturnHref(
  conversationId?: string | null,
  page?: number | string,
  source = "patent-search",
) {
  const pathname =
    source === "patent-search-formula"
      ? "/patent-search-formula"
      : source === "patent-report" ? "/report" : "/patent-search";
  if (!conversationId) return pathname;
  const params = new URLSearchParams({ conversationId });
  if (pathname === "/patent-search" && /^[1-9]\d{0,5}$/.test(String(page)))
    params.set("searchPage", String(page));
  return `${pathname}?${params}`;
}

export function patentReportDetailHref(patentId: string, conversationId: string) {
  return `/patents/${encodeURIComponent(patentId)}?${new URLSearchParams({ returnTo: "patent-report", conversationId })}`;
}

export function rememberPatentReportLocation(conversationId: string) {
  window.history.replaceState(window.history.state, "", patentSearchReturnHref(conversationId, undefined, "patent-report"));
}

/** 在当前历史条目记录结果位置，浏览器后退也能直接恢复对应的检索结果。 */
export function rememberPatentSearchLocation(
  conversationId: string | null,
  page: number,
) {
  window.history.replaceState(
    window.history.state,
    "",
    patentSearchReturnHref(conversationId, page),
  );
}
