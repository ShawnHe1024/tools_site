import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parsePageSelection,
  formatPageSelection,
  inspectPageSelection,
  countOperatorListImages,
  pdfImageToRgba,
  formatImageEntryName,
  safeStem,
  packImagesZip
} from '../sites/files/pdf-images.js';
import JSZip from '../sites/files/vendor/jszip.js';

test('parsePageSelection 支持全部提取、单页、多段范围、重叠去重与中文标点', () => {
  assert.deepEqual(parsePageSelection('all', '', 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(parsePageSelection('all', 'invalid-ignored-in-all', 3), [1, 2, 3]);
  assert.deepEqual(parsePageSelection('custom', '4', 10), [4]);
  assert.deepEqual(parsePageSelection('custom', '2-5', 10), [2, 3, 4, 5]);
  assert.deepEqual(parsePageSelection('custom', '8, 1 - 3, 2-4, 6, 6-6', 10), [1, 2, 3, 4, 6, 8]);
  assert.deepEqual(
    parsePageSelection('custom', '１，３～５、８；10—11', 12),
    [1, 3, 4, 5, 8, 10, 11]
  );
});

test('parsePageSelection 拒绝空值、非法格式、逆序范围与越界页码', () => {
  assert.throws(() => parsePageSelection('custom', '   ', 8), /请输入要提取的页码或范围/);
  assert.throws(() => parsePageSelection('custom', '0', 8), /从第 1 页开始/);
  assert.throws(() => parsePageSelection('custom', '1, abc', 8), /页码格式无效/);
  assert.throws(() => parsePageSelection('custom', '-3', 8), /页码格式无效/);
  assert.throws(() => parsePageSelection('custom', '3-', 8), /页码格式无效/);
  assert.throws(() => parsePageSelection('custom', '6-3', 8), /起始页不能大于结束页/);
  assert.throws(() => parsePageSelection('custom', '9', 8), /超出文档总页数（共 8 页）/);
  assert.throws(() => parsePageSelection('custom', '5-10', 8), /超出文档总页数（共 8 页）/);
});

test('pdfImageToRgba 正确转换 1bpp 按行对齐灰度、24bpp RGB 与 32bpp RGBA（透明与白底）', () => {
  // 5x2 的 1bpp 图像：每行占 1 字节，高 5 位有效
  // 第 1 行 10101_000 (0xa8) -> 白黑黑白白
  // 第 2 行 01001_000 (0x48) -> 黑白黑黑白
  const mono = pdfImageToRgba({
    width: 5,
    height: 2,
    kind: 1,
    data: new Uint8Array([0xa8, 0x48])
  });
  const monoLuma = [];
  for (let i = 0; i < mono.length; i += 4) {
    assert.equal(mono[i], mono[i + 1]);
    assert.equal(mono[i + 1], mono[i + 2]);
    assert.equal(mono[i + 3], 255);
    monoLuma.push(mono[i]);
  }
  assert.deepEqual(monoLuma, [255, 0, 255, 0, 255, 0, 255, 0, 0, 255]);

  const rgb = pdfImageToRgba({
    width: 2,
    height: 1,
    kind: 2,
    data: new Uint8Array([10, 20, 30, 200, 150, 100])
  });
  assert.deepEqual([...rgb], [10, 20, 30, 255, 200, 150, 100, 255]);

  const rgbaRaw = new Uint8Array([
    255, 0, 0, 255,     // 不透明红
    0, 0, 0, 0,         // 完全透明
    0, 100, 200, 128    // 半透明蓝
  ]);
  const keepAlpha = pdfImageToRgba({ width: 3, height: 1, kind: 3, data: rgbaRaw }, false);
  assert.deepEqual([...keepAlpha], [...rgbaRaw]);

  const overWhite = pdfImageToRgba({ width: 3, height: 1, kind: 3, data: rgbaRaw }, true);
  assert.deepEqual([...overWhite.slice(0, 8)], [255, 0, 0, 255, 255, 255, 255, 255]);
  assert.equal(overWhite[8], Math.round((0 * 128 + 255 * 127) / 255));
  assert.equal(overWhite[9], Math.round((100 * 128 + 255 * 127) / 255));
  assert.equal(overWhite[10], Math.round((200 * 128 + 255 * 127) / 255));
  assert.equal(overWhite[11], 255);
});

test('formatImageEntryName 与 packImagesZip 生成有序文件名及可解压 ZIP', async () => {
  assert.equal(
    formatImageEntryName('年度报告:2026?.pdf', 3, 2, 18, 'image/webp', false),
    '年度报告_2026_-p03-02.webp'
  );
  assert.equal(
    formatImageEntryName('slides.pdf', 7, 1, 120, 'image/jpeg', true),
    'slides-p007.jpg'
  );
  const longName = '超长文件名'.repeat(40) + '.pdf';
  assert.ok(new TextEncoder().encode(safeStem(longName)).length <= 160);

  const zipBlob = await packImagesZip([
    { name: 'doc-p1-01.webp', blob: new Blob([new Uint8Array([1, 2, 3, 4])]) },
    { name: 'doc-p2-01.webp', blob: new Blob([new Uint8Array([9, 8, 7])]) }
  ]);
  assert.equal(zipBlob.type, 'application/zip');
  const parsed = await JSZip.loadAsync(await zipBlob.arrayBuffer());
  assert.deepEqual(Object.keys(parsed.files).sort(), ['doc-p1-01.webp', 'doc-p2-01.webp']);
  assert.deepEqual([...await parsed.file('doc-p1-01.webp').async('uint8array')], [1, 2, 3, 4]);
  assert.deepEqual([...await parsed.file('doc-p2-01.webp').async('uint8array')], [9, 8, 7]);
});

test('formatPageSelection 与 inspectPageSelection 支持缩略图点选双向联动与输入中途部分高亮', () => {
  assert.equal(formatPageSelection([]), '');
  assert.equal(formatPageSelection([3]), '3');
  assert.equal(formatPageSelection([5, 2, 4, 3, 2, 9, 11, 10]), '2-5, 9-11');

  const all = inspectPageSelection('all', '', 4);
  assert.equal(all.valid, true);
  assert.deepEqual([...all.pages], [1, 2, 3, 4]);

  const empty = inspectPageSelection('custom', '  ', 6);
  assert.equal(empty.valid, false);
  assert.equal(empty.empty, true);
  assert.deepEqual([...empty.pages], []);

  const typing = inspectPageSelection('custom', '2, 4-', 6);
  assert.equal(typing.valid, false);
  assert.equal(typing.empty, false);
  assert.deepEqual([...typing.pages], [2]);
  assert.match(typing.error, /页码格式无效/);

  const valid = inspectPageSelection('custom', '1, 3-5', 6);
  assert.equal(valid.valid, true);
  assert.deepEqual([...valid.pages], [1, 3, 4, 5]);
});

test('countOperatorListImages 正确去重同页重复 XObject 并计入内联位图', () => {
  const OPS = {
    paintImageXObject: 85,
    paintInlineImageXObject: 86,
    paintInlineImageXObjectGroup: 87,
    paintImageXObjectRepeat: 88
  };
  const opList = {
    fnArray: [85, 85, 88, 86, 12],
    argsArray: [['img_1'], ['img_1'], ['g_logo', 1, 1, [0, 0]], [{ width: 10, height: 10 }], [1, 0, 0, 1, 0, 0]]
  };
  assert.equal(countOperatorListImages(opList, OPS), 3);
});

