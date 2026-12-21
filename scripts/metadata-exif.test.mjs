import assert from 'node:assert/strict';
import test from 'node:test';
import { editExif } from '../sites/files/metadata-exif.js';
import { load } from '../sites/files/vendor/exifreader.js';

const position = { latitude: '-33.1234567', longitude: '-115.999', altitude: '-20.5' };
const remove = { latitude: '', longitude: '', altitude: '' };

for (const order of ['II', 'MM']) {
  test(order + ' 字节序下修改经纬度、移除定位，保留相机和拍摄信息', () => {
    const header = new Uint8Array(order === 'II' ? [73, 73, 42, 0, 0, 0, 0, 0] : [77, 77, 0, 42, 0, 0, 0, 0]);
    const bytes = editExif(header, {
      ...position, model: 'Camera A', taken: '2024-02-29 12:13:14', iso: '125', exposureTime: '1/125'
    });
    const { gps } = load(bytes.buffer, { expanded: true });
    assert.deepEqual(gps, { Latitude: -33.1234567, Longitude: -115.999, Altitude: -20.5 });

    const zero = editExif(bytes, { latitude: '0', longitude: '0', altitude: '0' });
    assert.deepEqual(load(zero.buffer, { expanded: true }).gps, { Latitude: 0, Longitude: 0, Altitude: 0 });
    const stripped = editExif(bytes, remove);
    const tags = load(stripped.buffer, { expanded: true });
    assert.equal(tags.gps, undefined);
    assert.equal(tags.exif.Model.description, 'Camera A');
    assert.equal(tags.exif.DateTimeOriginal.description, '2024:02:29 12:13:14');
    assert.equal(tags.exif.ISOSpeedRatings.value, 125);
    assert.deepEqual(tags.exif.ExposureTime.value, [1, 125]);
    assert.deepEqual(editExif(stripped, position), bytes);
  });
}

test('只有定位时删除整个 EXIF，拒绝半组坐标和无效日期', () => {
  assert.equal(editExif(editExif(null, position), remove), null);
  assert.throws(() => editExif(null, { latitude: '0' }), /纬度和经度/);
  assert.throws(() => editExif(null, { ...position, latitude: '91' }), /纬度和经度/);
  assert.throws(() => editExif(null, { taken: '2025-02-29 00:00:00' }), /时间/);
});
