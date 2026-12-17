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
    'flat-300 listAgents': 'f2bad01addaca115af2dd88973395a93407b3adf722d6dd1ec627f00175d16ae',
    'flat-300 main': '95cda8997bf3c915ab0fa5107fe17951be6c8be82ca71e8b530b51731875a2df',
    'flat-300 GET /api/agents': '071ea0c70b88467e9f7775eb75b9a128a57128d56a6b83fab15c7ba3452f5a5e',
    'flat-300 GET /api/agents without agents:read': '49839546eb484f749491b008b59d794661eb04c3d4c94df0536169959420d9e7',
    'flat-300 effectiveOrchestration': '6e7cbc82882274b06ad705873ab8683d094336ef1ccdcddf61c5cc750a53ad76',
    'flat-300 subtrees': 'b62f9ff771abc10f8e721ea200111a6211de5af41804e4006b82dfdfc00ddd31',
    'flat-300 GET /api/agents/:name': '3032c83269ea5718529d88b4dd4b5699107fd5930c975ae69ab393fc9e1cc4af',
    'flat-300 provider agent counts': '524d7c53ce993994efd2aee3f7270c0764c771df3cd603b43807f9d9d54e162e',
    'star-300 listAgents': 'c11126ff09650170b10452174f7ebde079fcbff34ecfea236988aa18e874c0d4',
    'star-300 main': '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b',
    'star-300 GET /api/agents': '093a5f336c23ff84a9f90ff59b84ef4178ff964b3c980198b19b26f40cb17b52',
    'star-300 GET /api/agents without agents:read': 'ca7cff3dee0d9efa9673465f3dd6c1306f3858931df7d91400c5182fcadee37a',
    'star-300 effectiveOrchestration': '96c142fe33ddae7095d64a80ca93009b372e38a17d390c22924f3262fb2e85d2',
    'star-300 subtrees': '148c96eea20e4edccfd2403fa93e14a6c4bf57aac43dddf677b85bd0588cd6c9',
    'star-300 GET /api/agents/:name': '88406e095e73115896d67c3ac9dab6b3c7304335cf9da231a60177d86e67efb6',
    'star-300 provider agent counts': '524d7c53ce993994efd2aee3f7270c0764c771df3cd603b43807f9d9d54e162e',
    'chain-300 listAgents': '5f0f00bd1824b3fc3f93b26027a98491568505af5b5ab6883d8317c8096aad14',
    'chain-300 main': 'b3ab4dc2c18a7286760593bff42ab5e80872ab91b8049d6e744f385d05047e4a',
    'chain-300 GET /api/agents': '076c4fffb966e73432f7b8dc00840f8053b8e6a8ef6599b6058cbef353fadadb',
    'chain-300 GET /api/agents without agents:read': '2f45e421dfec97b93bb7f78ca608497a7cf582cc793f505040606b2b302975c3',
    'chain-300 effectiveOrchestration': 'a60d4a40f56eaf79fa0302c0af408caa9ccc9aa26d8113aca96cd66571d50bd4',
    'chain-300 subtrees': '781e4eaaabd52d5414f7a5b3827785bfe448784ace4ee3d6cb8e3302e34c79a5',
    'chain-300 GET /api/agents/:name': '59c5a01dd203973bc6a0b884d21dea63205b8b1b526086c68d1add2430b1c071',
    'chain-300 provider agent counts': '524d7c53ce993994efd2aee3f7270c0764c771df3cd603b43807f9d9d54e162e',
  });
});
