// 原交底书只保留在当前浏览器，服务端工作区只保存随机索引。旧文件随替换或过期清理。
const cacheName = "report-disclosures";
const lifetime = 10 * 24 * 60 * 60 * 1000;

async function accessFile(key: string, file?: File | null): Promise<File | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(cacheName, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore("sources").createIndex("expires", "expires");
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("sources", "readwrite");
      const store = tx.objectStore("sources");
      const now = Date.now();
      const expired = store.index("expires").openKeyCursor(IDBKeyRange.upperBound(now));
      expired.onsuccess = () => {
        const cursor = expired.result;
        if (cursor) {
          store.delete(cursor.primaryKey);
          cursor.continue();
        }
      };
      let result: File | undefined;
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(result);
      if (file === null) store.delete(key);
      else if (file) store.put({ file, expires: now + lifetime }, key);
      else {
        const read = store.get(key);
        read.onsuccess = () => {
          if (read.result?.expires > now) {
            result = read.result.file;
            store.put({ file: result, expires: now + lifetime }, key);
          }
        };
      }
    });
  } finally {
    db.close();
  }
}

export const readDisclosureFile = (key: string) => accessFile(key).catch(() => undefined);
export const saveDisclosureFile = (key: string, file: File) => accessFile(key, file);
export const removeDisclosureFile = (key: string) => accessFile(key, null).catch(() => undefined);
