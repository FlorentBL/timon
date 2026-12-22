/**
 * `strict_agent` on the creation body (TODO #1386): a boolean, read as "not
 * given" when null, refused with the field named when it is anything else.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTaskCreateBody } from './task-create-body.js';

const base = { title: 't', agent_name: 'a.b' };

test('strict_agent: true and false pass, null and absent read as not given', () => {
  const on = parseTaskCreateBody({ ...base, strict_agent: true });
  assert.ok(on.ok && on.value.strict_agent === true);
  const off = parseTaskCreateBody({ ...base, strict_agent: false });
  assert.ok(off.ok && off.value.strict_agent === false);
  const none = parseTaskCreateBody({ ...base, strict_agent: null });
  assert.ok(none.ok && none.value.strict_agent === undefined);
  const missing = parseTaskCreateBody(base);
  assert.ok(missing.ok && missing.value.strict_agent === undefined);
});

test('strict_agent: a string, a number or an object is refused, naming the field', () => {
  for (const bad of ['true', 1, {}, []]) {
    const r = parseTaskCreateBody({ ...base, strict_agent: bad });
    assert.equal(r.ok, false, JSON.stringify(bad));
    if (!r.ok) assert.match(r.error, /strict_agent/);
  }
});
