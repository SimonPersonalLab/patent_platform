require("../helpers/register.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { splitPatentImageText, findPatentImage } = require("../../src/modules/patents/domain/inline-patent-images.ts");

test("按正文占位符顺序定位文件，重复文件名不猜测", () => {
  const parts = splitPatentImageText("前文[[PATENT_IMAGE:SMS_36.JPG]]中间[[PATENT_IMAGE:sms_41.jpg]]后文");
  assert.deepEqual(parts.map(p => p.value), ["前文", "SMS_36.JPG", "中间", "sms_41.jpg", "后文"]);
  const images = [{ name: "sms_36.jpg" }, { name: "SMS_41.JPG" }];
  assert.equal(findPatentImage(parts[1].value, images, x => x.name), images[0]);
  assert.equal(findPatentImage(parts[3].value, [...images, { name: "SMS_41.JPG" }], x => x.name), undefined);
});
