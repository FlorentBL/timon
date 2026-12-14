/**
 * The rules of the `/bots` rail nobody can check by eye on a screenshot:
 * which agents are bots of this view, where a bot lands when its team is not
 * one the viewer can see, and where the agents of a project go.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PROJECT_GROUP, botMatches, groupBots, visibleGroups } from '@/plugins-client/bots/bots-rail';
import { NO_TEAM, mainBotOf, type Bot, type BotProject, type Team } from '@/plugins-client/bots/types';
import { isBotsViewAgent, isOrphanBot, linkedBot } from '@/plugins-client/bots/use-bots';

const bot = (over: Partial<Bot> & Pick<Bot, 'name'>): Bot => ({ ...over });
const team = (id: string, name: string): Team => ({ id, name, color: null, created_at: 0 });
const project = (slug: string, name?: string): BotProject => ({ slug, ...(name ? { name } : {}), color: null, icon: null });

test('a bot of this view has no project, no workspace hub, no ephemeral mission', () => {
  assert.equal(isOrphanBot(bot({ name: 'nina' }), null), true);
  assert.equal(isOrphanBot(bot({ name: 'timon.coder', project: 'timon' }), null), false);
  assert.equal(isOrphanBot(bot({ name: '_main.perso' }), null), false);
  assert.equal(isOrphanBot(bot({ name: 'tmp-42', ephemeral: true }), null), false);
});

test('the main agent is a bot of this view under the name the daemon flags, not the seed name', () => {
  const renamed = [bot({ name: 'Nova', main: true }), bot({ name: '_main', main: false }), bot({ name: 'nina', main: false })];
  const mainName = mainBotOf(renamed);
  assert.equal(mainName, 'Nova');
  assert.deepEqual(renamed.filter((b) => isOrphanBot(b, mainName)).map((b) => b.name), ['Nova', 'nina']);

  const seeded = [bot({ name: '_main', main: true }), bot({ name: '_main.perso', main: false })];
  const seedMain = mainBotOf(seeded);
  assert.deepEqual(seeded.filter((b) => isOrphanBot(b, seedMain)).map((b) => b.name), ['_main']);
});

test('teams come first in alphabetical order, the team-less section last', () => {
  const groups = groupBots(
    [bot({ name: 'zoe', team: 'tm-b' }), bot({ name: 'ada', team: 'tm-a' }), bot({ name: 'lou' })],
    [team('tm-b', 'Ventes'), team('tm-a', 'Accueil')],
  );
  assert.deepEqual(groups.map((g) => g.key), ['tm-a', 'tm-b', NO_TEAM]);
  assert.deepEqual(groups[2]?.bots.map((b) => b.name), ['lou']);
});

test('the main agent is never inside a group: the rail pins it above them, whatever its name', () => {
  const named = groupBots([bot({ name: 'Nova', main: true }), bot({ name: 'newagent', role: 'orchestrator' }), bot({ name: 'lou' })], []);
  assert.deepEqual(named.flatMap((g) => g.bots.map((b) => b.name)), ['lou', 'newagent']);
  // A daemon that predates the `main` flag: the seed orchestrator.
  const legacy = groupBots([bot({ name: '_main', role: 'orchestrator' }), bot({ name: 'lou' })], []);
  assert.deepEqual(legacy.flatMap((g) => g.bots.map((b) => b.name)), ['lou']);
});

test('a bot pointing at an invisible team falls back to the team-less section', () => {
  const groups = groupBots([bot({ name: 'lou', team: 'tm-gone' })], [team('tm-a', 'Accueil')]);
  assert.deepEqual(groups.map((g) => g.key), ['tm-a', NO_TEAM]);
  assert.deepEqual(groups[1]?.bots.map((b) => b.name), ['lou']);
});

test('the search keeps the bots whose name or role answers it, accents and case ignored', () => {
  assert.equal(botMatches(bot({ name: 'Élodie' }), 'elo'), true); // french-ok: an accented name, the folding under test
  assert.equal(botMatches(bot({ name: 'lou', role: 'Research' }), 'search'), true);
  assert.equal(botMatches(bot({ name: 'lou' }), 'zz'), false);
  assert.equal(botMatches(bot({ name: 'lou' }), '   '), true);
});

test('while searching a team with no match is dropped; without a search an empty team stays', () => {
  const groups = groupBots([bot({ name: 'ada', team: 'tm-a' }), bot({ name: 'lou' })], [team('tm-a', 'Accueil'), team('tm-b', 'Vide')]);
  assert.deepEqual(visibleGroups(groups, '').map((g) => g.key), ['tm-a', 'tm-b', NO_TEAM]);
  assert.deepEqual(visibleGroups(groups, 'lou').map((g) => g.key), [NO_TEAM]);
});

test('the view lists project agents too, but never a workspace hub or an ephemeral agent', () => {
  assert.equal(isBotsViewAgent(bot({ name: 'timon.coder', project: 'timon' }), null), true);
  assert.equal(isBotsViewAgent(bot({ name: '_main.perso' }), null), false);
  assert.equal(isBotsViewAgent(bot({ name: 'tmp-42', ephemeral: true, project: 'timon' }), null), false);
  assert.equal(isBotsViewAgent(bot({ name: '_main', main: true }), '_main'), true);
});

test('project-less groups come first, then one group per project in alphabetical order of name', () => {
  const groups = groupBots(
    [
      bot({ name: 'zed', project: 'zz' }),
      bot({ name: 'beta', project: 'ALPHA' }),
      bot({ name: 'ada', team: 'tm-a' }),
      bot({ name: 'lou' }),
      bot({ name: 'abe', project: 'alpha' }),
    ],
    [team('tm-a', 'Accueil')],
    [project('zz', 'Atelier'), project('alpha', 'Boutique')],
  );
  assert.deepEqual(groups.map((g) => g.key), ['tm-a', NO_TEAM, `${PROJECT_GROUP}zz`, `${PROJECT_GROUP}alpha`]);
  assert.equal(groups[2]?.project?.name, 'Atelier');
  assert.deepEqual(groups[3]?.bots.map((b) => b.name), ['abe', 'beta'], 'slugs compared without case');
  assert.equal(groups[3]?.team, null);
});

test('a project agent never lands in a team, even when it carries one', () => {
  const groups = groupBots([bot({ name: 'shop.coder', project: 'shop', team: 'tm-a' })], [team('tm-a', 'Accueil')], []);
  assert.deepEqual(groups.map((g) => [g.key, g.bots.map((b) => b.name)]), [['tm-a', []], [`${PROJECT_GROUP}shop`, ['shop.coder']]]);
  assert.equal(groups[1]?.project?.slug, 'shop', 'a project the list does not know is named by its slug');
});

test('the search covers project agents, and a project whose name answers keeps all its agents', () => {
  const groups = groupBots(
    [bot({ name: 'lou' }), bot({ name: 'shop.coder', project: 'shop' }), bot({ name: 'shop.reviewer', project: 'shop' })],
    [],
    [project('shop', 'Boutique')],
  );
  assert.deepEqual(visibleGroups(groups, 'review').map((g) => [g.key, g.bots.map((b) => b.name)]), [[`${PROJECT_GROUP}shop`, ['shop.reviewer']]]);
  assert.deepEqual(visibleGroups(groups, 'bout').flatMap((g) => g.bots.map((b) => b.name)), ['shop.coder', 'shop.reviewer']);
  assert.deepEqual(visibleGroups(groups, 'lou').map((g) => g.key), [NO_TEAM]);
});

test('a ?agent= link selects an agent of the list, and nothing else', () => {
  const listed = [bot({ name: 'nova', main: true }), bot({ name: 'timon.coder', project: 'timon' })];
  assert.equal(linkedBot(listed, 'timon.coder')?.name, 'timon.coder');
  assert.equal(linkedBot(listed, 'Timon.Coder')?.name, 'timon.coder', 'named without case, like agent folders');
  assert.equal(linkedBot(listed, 'stranger'), null, 'unknown or not visible: no selection');
  assert.equal(linkedBot(listed, '_main.perso'), null);
  assert.equal(linkedBot(listed, ''), null);
  assert.equal(linkedBot(listed, null), null);
});

test('bots are listed and found by the name people read, and still found by their identifier', () => {
  const bots = [
    bot({ name: 'zed', display_name: 'Ada Lovelace 🚀' }),
    bot({ name: 'bob' }),
    bot({ name: 'amy', display_name: 'Zoë (ops)' }), // french-ok: an accented name is the case under test
  ];
  const [group] = groupBots(bots, []);
  assert.deepEqual(group!.bots.map((b) => b.name), ['zed', 'bob', 'amy'], 'Ada…, bob, Zoë…'); // french-ok: an accented name is the case under test
  assert.equal(botMatches(bots[0]!, 'lovelace'), true);
  assert.equal(botMatches(bots[0]!, 'zed'), true, 'the identifier still answers');
  assert.equal(botMatches(bots[2]!, 'zoe'), true, 'accents ignored in a display name too');
  assert.equal(botMatches(bots[1]!, 'ada'), false);
});
