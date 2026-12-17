import { test } from 'node:test';
import assert from 'node:assert/strict';

import { firstBatchLeftRowsOut, LIST_FIRST_BATCH } from './list-first-batch';

test('a short read is complete only when nothing was left out', () => {
  assert.equal(firstBatchLeftRowsOut({ has_more: true }, LIST_FIRST_BATCH, LIST_FIRST_BATCH), true);
  assert.equal(firstBatchLeftRowsOut({ has_more: false }, LIST_FIRST_BATCH, LIST_FIRST_BATCH), false, 'exactly a screenful, and no more');
  // A route without `has_more`: a full batch may hide more rows, a short one does not.
  assert.equal(firstBatchLeftRowsOut({}, LIST_FIRST_BATCH, LIST_FIRST_BATCH), true);
  assert.equal(firstBatchLeftRowsOut({}, 12, LIST_FIRST_BATCH), false);
  assert.equal(firstBatchLeftRowsOut({ has_more: 'yes' }, 3, LIST_FIRST_BATCH), false);
});
