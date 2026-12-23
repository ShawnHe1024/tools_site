import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyDihedralAction,
  maxInscribedRotatedRect,
  computeRotatedDimensions,
  hexToRgbTuple,
  rgbTupleToHex
} from '../sites/files/image-tools.js';
import {
  inpaintTelea,
  dilateMask,
  unmixDocumentWatermark
} from '../sites/files/dewatermark-core.js';

test('applyDihedralAction 严格按屏幕视觉坐标系合成旋转与水平/垂直翻转', () => {
  let s = { quadrant: 0, flipX: false };
  // 连续右转 4 次回到初始状态
  for (let i = 0; i < 4; i++) s = applyDihedralAction(s, 'cw');
  assert.deepEqual(s, { quadrant: 0, flipX: false });

  // 验证屏幕空间群律：对任意测试向量 (x, y) 应用变换，比较动作前后的屏幕坐标变化
  const transformPoint = ({ quadrant, flipX }, [x, y]) => {
    let px = x, py = y;
    for (let i = 0; i < quadrant; i++) [px, py] = [-py, px]; // 顺时针 90° (Y 轴向下)
    if (flipX) px = -px;
    return [px, py];
  };

  let cur = { quadrant: 1, flipX: false }; // 先右转 90°
  const before = transformPoint(cur, [3, 7]);
  // 在当前屏幕上点“水平翻转”，屏幕 X 坐标必须取反，Y 坐标保持不变
  const afterFlipX = applyDihedralAction(cur, 'flipX');
  assert.deepEqual(transformPoint(afterFlipX, [3, 7]), [-before[0], before[1]]);

  // 在翻转状态下再点“垂直翻转”，屏幕 Y 坐标必须取反，X 坐标保持不变
  const beforeV = transformPoint(afterFlipX, [3, 7]);
  const afterFlipY = applyDihedralAction(afterFlipX, 'flipY');
  assert.deepEqual(transformPoint(afterFlipY, [3, 7]), [beforeV[0], -beforeV[1]]);

  // 在翻转状态下再点“右转 90°”，屏幕点 (sx, sy) 必须变为 (-sy, sx)
  const beforeCw = transformPoint(afterFlipX, [3, 7]);
  const afterCw = applyDihedralAction(afterFlipX, 'cw');
  assert.deepEqual(transformPoint(afterCw, [3, 7]), [-beforeCw[1], beforeCw[0]]);

  assert.deepEqual(applyDihedralAction(afterCw, 'reset'), { quadrant: 0, flipX: false });
});

test('maxInscribedRotatedRect 与 computeRotatedDimensions 保证内接裁边无空白角且比例一致', () => {
  assert.deepEqual(computeRotatedDimensions(800, 600, { quadrant: 1, fineDeg: 0 }), {
    width: 600, height: 800, baseW: 600, baseH: 800, rad: 0
  });

  for (const deg of [5, 12.5, 30, 45]) {
    const rad = deg * Math.PI / 180;
    const W = 1000, H = 600;
    const { width: wr, height: hr } = maxInscribedRotatedRect(W, H, rad);
    assert.ok(wr > 0 && wr < W);
    assert.ok(hr > 0 && hr < H);
    // 四个内接顶点反向旋转 -rad 后必须全部落在原矩形 [-W/2, W/2] x [-H/2, H/2] 内部
    const c = Math.cos(rad), s = Math.sin(rad);
    for (const sx of [-0.5, 0.5]) {
      for (const sy of [-0.5, 0.5]) {
        const x = sx * wr, y = sy * hr;
        const rx = Math.abs(x * c + y * s);
        const ry = Math.abs(-x * s + y * c);
        assert.ok(rx <= W / 2 + 1e-6, `deg=${deg} rx=${rx} > ${W / 2}`);
        assert.ok(ry <= H / 2 + 1e-6, `deg=${deg} ry=${ry} > ${H / 2}`);
      }
    }
  }

  const expanded = computeRotatedDimensions(400, 300, { quadrant: 0, fineDeg: 15, edgeMode: 'white' });
  assert.ok(expanded.width > 400 && expanded.height > 300);
});

test('inpaintTelea 结合外扩掩码在渐变背景上干净消除带抗锯齿边缘的局部水印', () => {
  const W = 80, H = 60;
  const groundTruth = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      groundTruth[p] = 25 + Math.round(x * 2.2);
      groundTruth[p + 1] = 35 + Math.round(y * 2.5);
      groundTruth[p + 2] = 140;
      groundTruth[p + 3] = 255;
    }
  }

  const watermarked = new Uint8ClampedArray(groundTruth);
  const mask = new Uint8Array(W * H);
  // 在 (28..42, 22..32) 叠加亮白水印及 1px 半透明抗锯齿边缘，但用户涂抹掩码仅覆盖核心 (29..41, 23..31)
  for (let y = 22; y <= 32; y++) {
    for (let x = 28; x <= 42; x++) {
      const p = (y * W + x) * 4;
      const onFringe = x === 28 || x === 42 || y === 22 || y === 32;
      const alpha = onFringe ? 0.45 : 0.95;
      watermarked[p] = Math.round(watermarked[p] * (1 - alpha) + 255 * alpha);
      watermarked[p + 1] = Math.round(watermarked[p + 1] * (1 - alpha) + 255 * alpha);
      watermarked[p + 2] = Math.round(watermarked[p + 2] * (1 - alpha) + 255 * alpha);
      if (!onFringe) mask[y * W + x] = 255;
    }
  }

  const dilated = dilateMask(mask, W, H, 2);
  assert.equal(dilated[22 * W + 28], 255); // 外扩成功覆盖 1px 抗锯齿边缘

  const repaired = inpaintTelea(watermarked, W, H, mask, { radius: 8, expandPx: 2 });
  let errSum = 0, count = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      if (x >= 28 && x <= 42 && y >= 22 && y <= 32) {
        errSum += (
          Math.abs(repaired[p] - groundTruth[p]) +
          Math.abs(repaired[p + 1] - groundTruth[p + 1]) +
          Math.abs(repaired[p + 2] - groundTruth[p + 2])
        ) / 3;
        count++;
      } else if (x < 24 || x > 46 || y < 18 || y > 36) {
        // 掩码外像素必须严丝合缝保持原值
        assert.equal(repaired[p], groundTruth[p]);
        assert.equal(repaired[p + 1], groundTruth[p + 1]);
        assert.equal(repaired[p + 2], groundTruth[p + 2]);
      }
    }
  }
  const mae = errSum / count;
  assert.ok(mae < 3.5, `Expected repaired gradient MAE < 3.5, got ${mae}`);
});

test('unmixDocumentWatermark 清除文档浅色及半透明抗锯齿底纹并完整保留深色正文', () => {
  // 4 个测试像素：白底、深黑正文、红色半透明水印核心、红色浅抗锯齿边缘
  const src = new Uint8ClampedArray([
    255, 255, 255, 255, // 纯白纸张
    28,  30,  32,  255, // 深色正文墨迹
    235, 185, 185, 255, // 浅红水印主体
    246, 222, 222, 255  // 浅红水印抗锯齿过渡边缘 (落在白->浅红线段上)
  ]);

  const cleaned = unmixDocumentWatermark(src, {
    targetColor: [235, 185, 185],
    paperColor: [255, 255, 255],
    tolerance: 32,
    protectDark: 60
  });

  // 纸张保持纯白
  assert.deepEqual([...cleaned.slice(0, 4)], [255, 255, 255, 255]);
  // 深色正文丝毫无损
  assert.deepEqual([...cleaned.slice(4, 8)], [28, 30, 32, 255]);
  // 浅红水印主体与抗锯齿过渡边缘均还原为白底
  assert.deepEqual([...cleaned.slice(8, 12)], [255, 255, 255, 255]);
  assert.deepEqual([...cleaned.slice(12, 16)], [255, 255, 255, 255]);

  assert.deepEqual(hexToRgbTuple('#eb9532'), [235, 149, 50]);
  assert.equal(rgbTupleToHex([235, 149, 50]), '#eb9532');
});
