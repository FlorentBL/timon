/**
 * The agent lists of 300 agents answer exactly what they answered before their
 * reads were made cheaper (fixture: `tests/helpers/agent-list-answers.ts`).
 * A file of its own: on Windows it takes half a file's time budget.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { listAnswers } = await import('../../../tests/helpers/agent-list-answers.js');

test('the agent list answers stay the same for 300 agents, flat, star and chain', async () => {
  assert.deepEqual(await listAnswers(300), {
    'flat-300 listAgents': '05d419a61636447d8f0dbaf7ac37abf0c01fe052dd6333468b540d992ec6446f',
    'flat-300 main': '95cda8997bf3c915ab0fa5107fe17951be6c8be82ca71e8b530b51731875a2df',
    'flat-300 GET /api/agents': '7257d6ffb21459577e30f1a0b9c1a590d5d0b7114098bc5a0b861ca5de2962d2',
    'flat-300 GET /api/agents without agents:read': '49839546eb484f749491b008b59d794661eb04c3d4c94df0536169959420d9e7',
    'flat-300 effectiveOrchestration': '6e7cbc82882274b06ad705873ab8683d094336ef1ccdcddf61c5cc750a53ad76',
    'flat-300 subtrees': 'b62f9ff771abc10f8e721ea200111a6211de5af41804e4006b82dfdfc00ddd31',
    'flat-300 GET /api/agents/:name': '11df481526414f777de43d2fbd5887120747bd5ffe8fe96930c09737f9a3413c',
    'flat-300 provider agent counts': 'c43be4b80c643b0db203fe10cd0d67f42169abdbeb330132b580e1f1b8cd6b0a',
    'star-300 listAgents': 'a1edce01e6af01070541ff28219497f5a51e2a31295afe922ed47ed5d1516a9d',
    'star-300 main': '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b',
    'star-300 GET /api/agents': '46ffd41465e9b13410fb69a81a8e3c3cfc96352f7acdad168303299810f3cb73',
    'star-300 GET /api/agents without agents:read': 'ca7cff3dee0d9efa9673465f3dd6c1306f3858931df7d91400c5182fcadee37a',
    'star-300 effectiveOrchestration': '96c142fe33ddae7095d64a80ca93009b372e38a17d390c22924f3262fb2e85d2',
    'star-300 subtrees': '148c96eea20e4edccfd2403fa93e14a6c4bf57aac43dddf677b85bd0588cd6c9',
    'star-300 GET /api/agents/:name': '2c2e72bb8aa0781d26e29282126e4a27043432b1193e88ee573f31f768edb439',
    'star-300 provider agent counts': 'c43be4b80c643b0db203fe10cd0d67f42169abdbeb330132b580e1f1b8cd6b0a',
    'chain-300 listAgents': 'ef027a42b56e334be09ec56aa102e5e732edced0f3717737c0442fa67f33ab93',
    'chain-300 main': 'b3ab4dc2c18a7286760593bff42ab5e80872ab91b8049d6e744f385d05047e4a',
    'chain-300 GET /api/agents': '618f0cdd07f725a17d0e0b09b5e85ccc8d27e4dcc1e0af60579f2c0c8075a42e',
    'chain-300 GET /api/agents without agents:read': '2f45e421dfec97b93bb7f78ca608497a7cf582cc793f505040606b2b302975c3',
    'chain-300 effectiveOrchestration': 'a60d4a40f56eaf79fa0302c0af408caa9ccc9aa26d8113aca96cd66571d50bd4',
    'chain-300 subtrees': '781e4eaaabd52d5414f7a5b3827785bfe448784ace4ee3d6cb8e3302e34c79a5',
    'chain-300 GET /api/agents/:name': '0b7d11524b29a765087c8202c7b57cbcffc697cc220d30d1e0aabd5a712e52a5',
    'chain-300 provider agent counts': 'c43be4b80c643b0db203fe10cd0d67f42169abdbeb330132b580e1f1b8cd6b0a',
  });
});
