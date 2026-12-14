import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentsInMission, parseProjectsActivity, projectLastActivity } from './projects-activity';

const days = ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'];

test('reads the activity route, fields renamed for the app', () => {
  const parsed = parseProjectsActivity({
    activity: { timon: 10 },
    in_mission: { timon: ['timon.coder', 'timon.reviewer'] },
    days,
    workspaces: { studio: { missions_per_day: [0, 1, 2, 3, 4, 5, 6] } },
  });
  assert.deepEqual(parsed, {
    activity: { timon: 10 },
    inMission: { timon: ['timon.coder', 'timon.reviewer'] },
    days,
    workspaces: { studio: { missionsPerDay: [0, 1, 2, 3, 4, 5, 6] } },
  });
  assert.deepEqual(agentsInMission(parsed, 'TIMON'), ['timon.coder', 'timon.reviewer']);
  assert.deepEqual(agentsInMission(parsed, 'other'), []);
});

test('an older daemon sends the activity alone; a malformed curve is dropped', () => {
  assert.deepEqual(parseProjectsActivity({ activity: { a: 1, b: 'x' } }), { activity: { a: 1 }, inMission: {}, days: [], workspaces: {} });
  const short = parseProjectsActivity({ activity: {}, in_mission: {}, days, workspaces: { w: { missions_per_day: [1, 2] } } });
  assert.deepEqual(short.workspaces, {});
  assert.deepEqual(parseProjectsActivity(null).days, []);
});

test('a project\'s last activity takes the later of the route and the record, slug without case', () => {
  const activity = parseProjectsActivity({ activity: { shop: 500 } });
  assert.equal(projectLastActivity(activity, { slug: 'Shop', last_activity: 300 }), 500);
  assert.equal(projectLastActivity(activity, { slug: 'shop', last_activity: 900 }), 900);
  assert.equal(projectLastActivity(null, { slug: 'blog', last_activity: 200 }), 200);
  assert.equal(projectLastActivity(activity, { slug: 'blog' }), null);
});
