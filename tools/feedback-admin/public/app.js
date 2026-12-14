const $ = (id) => document.getElementById(id);
const labels = { bug: "功能异常", result: "结果不准确", suggestion: "改进建议", other: "其他意见" };
let page = 1, total = 0, activeQuery = "", activeCategory = "", loading = false;
let requestVersion = 0;
function params() { return new URLSearchParams({ q: activeQuery, category: activeCategory, page }); }
function showLogin() { $("workspace").hidden = true; $("login").hidden = false; $("password").value = ""; $("image-dialog").close(); $("large-image").removeAttribute("src"); $("feedback-list").replaceChildren(); }
function element(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
async function api(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
  if (response.status === 401) { showLogin(); throw new Error("登录已过期，请重新登录"); }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "请求失败");
  return data;
}
function render(item) {
  const card = element("article", "feedback-card");
  const top = element("div", "card-top");
  const date = element("time", "date", new Date(item.created_at).toLocaleString("zh-CN")); date.dateTime = item.created_at;
  top.append(element("span", `badge ${Object.hasOwn(labels,item.category) ? item.category : ""}`, labels[item.category] || item.category), element("span", "module", item.module), date);
  card.append(top, element("p", "content", item.content));
  if (item.images.length) {
    const images = element("div", "screenshots");
    for (const image of item.images) {
      const url = `/api/images/${encodeURIComponent(image.id)}`;
      const tile = element("div", "screenshot");
      const button = element("button", "image-button"); button.type="button"; button.setAttribute("aria-label", `放大截图：${image.filename}`);
      const preview = element("img"); preview.src = url; preview.alt = image.filename; preview.loading = "lazy";
      button.append(preview); button.addEventListener("click", () => { $("large-image").src=url; $("image-name").textContent=image.filename; $("download-image").href=`${url}?download=1`; $("image-dialog").showModal(); });
      const caption = element("div", "image-caption"); const name = element("span", "", image.filename); name.title=image.filename;
      const download = element("a", "", "下载"); download.href=`${url}?download=1`; download.setAttribute("aria-label", `下载截图：${image.filename}`);
      caption.append(name, download); tile.append(button,caption); images.append(tile);
    }
    card.append(images);
  }
  card.append(element("p", "metadata", `编号：${item.id} · 页面：${item.page}`));
  return card;
}
async function load() {
  const version = ++requestVersion;
  loading = true; $("error").hidden=true; $("summary").textContent="正在读取反馈…"; $("feedback-list").setAttribute("aria-busy","true"); $("prev").disabled=true; $("next").disabled=true;
  try {
    const data = await api(`/api/feedback?${params()}`);
    if (version !== requestVersion) return;
    total=data.total;
    $("feedback-list").replaceChildren(...(data.items.length ? data.items.map(render) : [element("div", "empty", "暂无符合条件的反馈。可以调整筛选，或请测试用户提交意见。") ]));
    $("summary").textContent=`共 ${total} 条反馈 · 每页 20 条`;
    $("page-info").textContent=`第 ${page} / ${Math.max(1,Math.ceil(total/20))} 页`;
    $("export").href=`/api/export?${params()}`;
  } catch(error) { if(version===requestVersion) { $("error").textContent=error.message; $("error").hidden=false; $("summary").textContent="读取未完成"; $("feedback-list").replaceChildren(); } }
  finally { if(version===requestVersion) { loading=false; $("feedback-list").setAttribute("aria-busy","false"); $("prev").disabled=page<=1; $("next").disabled=page*20>=total; } }
}
$("login-form").addEventListener("submit",async event=>{
  event.preventDefault(); $("login-button").disabled=true; $("login-error").textContent="";
  try { await api("/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:$("password").value})}); $("password").value=""; $("login").hidden=true; $("workspace").hidden=false; await load(); }
  catch(error) { $("login-error").textContent=error.message; } finally { $("login-button").disabled=false; }
});
$("logout").addEventListener("click",async()=>{ try { await api("/api/logout",{method:"POST"}); ++requestVersion; showLogin(); } catch(error) { $("error").textContent=error.message; $("error").hidden=false; } });
$("filters").addEventListener("submit",event=>{event.preventDefault();activeQuery=$("query").value.trim();activeCategory=$("category").value;page=1;void load();});
$("reset").addEventListener("click",()=>{$("filters").reset();activeQuery="";activeCategory="";page=1;void load();});
$("refresh").addEventListener("click",()=>void load());
$("prev").addEventListener("click",()=>{if(!loading&&page>1){page--;void load();}});
$("next").addEventListener("click",()=>{if(!loading&&page*20<total){page++;void load();}});
$("close-image").addEventListener("click",()=>$("image-dialog").close());
$("export").addEventListener("click",async event=>{
  event.preventDefault();
  try {
    const response=await fetch(`/api/export?${params()}`,{signal:AbortSignal.timeout(30000)});
    if(!response.ok){const data=await response.json();if(response.status===401)showLogin();throw new Error(data.error);}
    const url=URL.createObjectURL(await response.blob());const link=element("a");link.href=url;link.download="feedback.csv";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(error){$("error").textContent=error.message;$("error").hidden=false;}
});
void (async()=>{try{const response=await fetch("/api/session");if(response.ok){$("login").hidden=true;$("workspace").hidden=false;await load();}}catch{ $("login-error").textContent="管理服务连接失败，请检查启动窗口。"; }})();
