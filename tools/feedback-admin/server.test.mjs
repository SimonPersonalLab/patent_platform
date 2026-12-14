import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import { createAdminServer, csvCell, filters } from "./server.mjs";

test("filters parameterize input and CSV neutralizes formulas", () => {
  const {where,values}=filters(new URLSearchParams({q:"'; DROP TABLE x; --",category:"bug"}));
  assert.ok(!where.includes("DROP TABLE"));
  assert.match(where,/\$2/);
  assert.equal(values[0],"bug");
  assert.throws(()=>filters(new URLSearchParams({category:"unknown"})));
  assert.equal(csvCell("=1+1"),'"\'=1+1"');
  assert.equal(csvCell('a"b'),'"a""b"');
});

test("independent admin login, list, image access, export and logout", async t => {
  const probe=net.createServer(); probe.listen(0,"127.0.0.1"); await once(probe,"listening");
  const port=probe.address().port; await new Promise(resolve=>probe.close(resolve));
  const id="12345678-1234-1234-1234-123456789012";
  const calls=[];
  const pool={query:async(sql,values)=>{
    calls.push({sql,values});
    if(sql.includes("SELECT count(*)::int AS total"))return {rows:[{total:1}]};
    if(sql.includes("SELECT filename"))return {rows:[{filename:"截图.png",mime_type:"image/png",image_data:Buffer.from("image-bytes")}]};
    return {rows:[{id,category:"bug",module:"通用问答",content:"=测试反馈",page:"/qa",created_at:"2026-10-21T00:00:00Z",image_count:1,images:[{id,filename:"截图.png",size:11}]}]};
  }};
  const server=createAdminServer({pool,password:"test-password",port});
  server.listen(port,"127.0.0.1"); await once(server,"listening");
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  const base=`http://127.0.0.1:${port}`;
  const req=(route,opts={})=>fetch(base+route,opts);
  assert.equal((await req("/")).status,200);
  assert.equal((await req("/api/feedback")).status,401);
  assert.equal((await req(`/api/images/${id}`)).status,401);
  assert.equal(calls.length,0);
  assert.equal((await req("/api/login",{method:"POST",headers:{origin:"http://other"},body:'{}'})).status,403);
  const login=await req("/api/login",{method:"POST",headers:{origin:base},body:JSON.stringify({password:"test-password"})});
  assert.equal(login.status,200);
  assert.match(login.headers.get("set-cookie"),/HttpOnly; SameSite=Strict/);
  const headers={cookie:login.headers.get("set-cookie").split(";")[0]};
  const list=await req("/api/feedback?category=bug&q=测试&page=2",{headers});
  assert.equal(list.status,200);assert.equal((await list.json()).items[0].id,id);
  assert.equal(calls.at(-1).values.at(-1),20);
  const image=await req(`/api/images/${id}?download=1`,{headers});
  assert.equal(image.headers.get("content-type"),"image/png");
  assert.match(image.headers.get("content-disposition"),/^attachment/);
  assert.equal(await image.text(),"image-bytes");
  const csv=await req("/api/export",{headers});
  assert.equal(csv.status,200);assert.match(await csv.text(),/'=测试反馈/);
  assert.equal((await req("/api/feedback?page=-1",{headers})).status,400);
  assert.equal((await req("/api/logout",{method:"POST",headers:{...headers,origin:base}})).status,200);
  assert.equal((await req("/api/feedback",{headers})).status,401);
});
