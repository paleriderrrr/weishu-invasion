import assert from 'node:assert/strict';
import test from 'node:test';
import { groupOffsets } from '../../public/js/render/app/groupFigures.js';

test('monster group feet spread within their tile with stable positions per piece', () => {
  for (let uid = 1; uid <= 40; uid++) {
    for (let count = 2; count <= 8; count++) {
      const positions = groupOffsets(uid, count);
      assert.equal(positions.length, count);
      assert.deepEqual(positions, groupOffsets(uid, count));
      assert(positions.every(({ x, y }) => Math.abs(x) < 0.5 && Math.abs(y) < 0.5));
      assert.equal(new Set(positions.map(({ x, y }) => `${x},${y}`)).size, count);
    }
  }
  assert.notDeepEqual(groupOffsets(1, 2), groupOffsets(2, 2));
});
