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
    'flat-300 listAgents': '9d2219430ac949793d83e0ffc9c309770350a808a61a29cc3fa10a807882afbd',
    'flat-300 main': '95cda8997bf3c915ab0fa5107fe17951be6c8be82ca71e8b530b51731875a2df',
    'flat-300 GET /api/agents': '5a227294deb668be2fd5e6b565b66dfad440c40a22477133700461d4c085d066',
    'flat-300 GET /api/agents without agents:read': '49839546eb484f749491b008b59d794661eb04c3d4c94df0536169959420d9e7',
    'flat-300 effectiveOrchestration': '6e7cbc82882274b06ad705873ab8683d094336ef1ccdcddf61c5cc750a53ad76',
    'flat-300 subtrees': 'b62f9ff771abc10f8e721ea200111a6211de5af41804e4006b82dfdfc00ddd31',
    'flat-300 GET /api/agents/:name': '9a032bf9c1173a98222f6fcca00436057586a2231dd1a07c978eb7ea4e34ad0f',
    'flat-300 provider agent counts': 'c43be4b80c643b0db203fe10cd0d67f42169abdbeb330132b580e1f1b8cd6b0a',
    'star-300 listAgents': '08a7b1cf0bce77f683325ff54f10caed245282a3f3b61e89003929816b8b3b23',
    'star-300 main': '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b',
    'star-300 GET /api/agents': '6d2b6d36c591afb7633a0c284bc651a9d8b5df5ae3b841d42fa89c757774831b',
    'star-300 GET /api/agents without agents:read': 'ca7cff3dee0d9efa9673465f3dd6c1306f3858931df7d91400c5182fcadee37a',
    'star-300 effectiveOrchestration': '96c142fe33ddae7095d64a80ca93009b372e38a17d390c22924f3262fb2e85d2',
    'star-300 subtrees': '148c96eea20e4edccfd2403fa93e14a6c4bf57aac43dddf677b85bd0588cd6c9',
    'star-300 GET /api/agents/:name': '028e99a8415e0d714197a1f68db5774cc18e201c665a37c7351ac33dfe04191f',
    'star-300 provider agent counts': 'c43be4b80c643b0db203fe10cd0d67f42169abdbeb330132b580e1f1b8cd6b0a',
    'chain-300 listAgents': '4cece808e993313ef313fe804c345efd1544e49d230e52a2d197e37bdc9bc465',
    'chain-300 main': 'b3ab4dc2c18a7286760593bff42ab5e80872ab91b8049d6e744f385d05047e4a',
    'chain-300 GET /api/agents': '009f150ac2c4b363090bc5c723f480d8d39df795231f2459e36f1b098de28d2c',
    'chain-300 GET /api/agents without agents:read': '2f45e421dfec97b93bb7f78ca608497a7cf582cc793f505040606b2b302975c3',
    'chain-300 effectiveOrchestration': 'a60d4a40f56eaf79fa0302c0af408caa9ccc9aa26d8113aca96cd66571d50bd4',
    'chain-300 subtrees': '781e4eaaabd52d5414f7a5b3827785bfe448784ace4ee3d6cb8e3302e34c79a5',
    'chain-300 GET /api/agents/:name': '648d60b993cfd5ab026f40a696be0eee582ba4f269e9a91ea919e379b9f9dffb',
    'chain-300 provider agent counts': 'c43be4b80c643b0db203fe10cd0d67f42169abdbeb330132b580e1f1b8cd6b0a',
  });
});
