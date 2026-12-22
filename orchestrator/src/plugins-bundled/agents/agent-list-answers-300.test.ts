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
    'flat-300 listAgents': '313bd7da065b868845ccb8957565a557632f7620091e80010100f5bb49d586c4',
    'flat-300 main': '95cda8997bf3c915ab0fa5107fe17951be6c8be82ca71e8b530b51731875a2df',
    'flat-300 GET /api/agents': 'a5672760e36c1baa02bb4e3a19a5cd364049c66c3d9f4f2e6d085635719d33d5',
    'flat-300 GET /api/agents without agents:read': '49839546eb484f749491b008b59d794661eb04c3d4c94df0536169959420d9e7',
    'flat-300 effectiveOrchestration': '6e7cbc82882274b06ad705873ab8683d094336ef1ccdcddf61c5cc750a53ad76',
    'flat-300 subtrees': 'b62f9ff771abc10f8e721ea200111a6211de5af41804e4006b82dfdfc00ddd31',
    'flat-300 GET /api/agents/:name': 'db9585cd72964a5f791da861559301ae7279438cda91df1024db1b91bfa715ed',
    'flat-300 provider agent counts': 'c43be4b80c643b0db203fe10cd0d67f42169abdbeb330132b580e1f1b8cd6b0a',
    'star-300 listAgents': 'c45226ed2f2be1499c9f8a51c77c98df3513a44399e97acb615945bc0fecec85',
    'star-300 main': '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b',
    'star-300 GET /api/agents': '85cb32709cd680509481b29396358cc79ed2b78ea4c9f95ef2ebf5bc57d70fa1',
    'star-300 GET /api/agents without agents:read': 'ca7cff3dee0d9efa9673465f3dd6c1306f3858931df7d91400c5182fcadee37a',
    'star-300 effectiveOrchestration': '96c142fe33ddae7095d64a80ca93009b372e38a17d390c22924f3262fb2e85d2',
    'star-300 subtrees': '148c96eea20e4edccfd2403fa93e14a6c4bf57aac43dddf677b85bd0588cd6c9',
    'star-300 GET /api/agents/:name': '00152f1d59f532fa76cdfe6464e6e49a94f29d945f820ef424aa0404edd86496',
    'star-300 provider agent counts': 'c43be4b80c643b0db203fe10cd0d67f42169abdbeb330132b580e1f1b8cd6b0a',
    'chain-300 listAgents': '9f13293e5dad17673cf1bc60e662d2e075753ec53dd006ebe411c144752c5f6d',
    'chain-300 main': 'b3ab4dc2c18a7286760593bff42ab5e80872ab91b8049d6e744f385d05047e4a',
    'chain-300 GET /api/agents': '08f3f0145d4d4413ff7a341bf0c0ca3d89b971b4379e0a8a9b4adf90fda2e1b0',
    'chain-300 GET /api/agents without agents:read': '2f45e421dfec97b93bb7f78ca608497a7cf582cc793f505040606b2b302975c3',
    'chain-300 effectiveOrchestration': 'a60d4a40f56eaf79fa0302c0af408caa9ccc9aa26d8113aca96cd66571d50bd4',
    'chain-300 subtrees': '781e4eaaabd52d5414f7a5b3827785bfe448784ace4ee3d6cb8e3302e34c79a5',
    'chain-300 GET /api/agents/:name': '546669670cb03640a1c3a4e95b8bcf9b4fd602b3bfbacb66c05afbb19bf91037',
    'chain-300 provider agent counts': 'c43be4b80c643b0db203fe10cd0d67f42169abdbeb330132b580e1f1b8cd6b0a',
  });
});
