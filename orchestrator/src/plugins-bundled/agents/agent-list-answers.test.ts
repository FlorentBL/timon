/**
 * The agent lists of 10 and 100 agents and the activity strip answer exactly
 * what they answered before their reads were made cheaper (fixture:
 * `tests/helpers/agent-list-answers.ts`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { activeAnswers, listAnswers } = await import('../../../tests/helpers/agent-list-answers.js');

test('the agent list answers stay the same for 10 and 100 agents, flat, star and chain', async () => {
  assert.deepEqual({ ...await listAnswers(10), ...await listAnswers(100) }, {
    'flat-10 listAgents': '82303d2a9d01c43e2c91c5d77cb37276b2fa9eae53392b1a0fea7cc703f40c2b',
    'flat-10 main': '95cda8997bf3c915ab0fa5107fe17951be6c8be82ca71e8b530b51731875a2df',
    'flat-10 GET /api/agents': '973da634b7ca852128e8fd13783844fbd5dfb1f904d339961c6584a9bbf746dc',
    'flat-10 GET /api/agents without agents:read': '1609a8ad3c617dbf995e3d10e42d13f91ff85d29c228c804900e15b0b157e24e',
    'flat-10 effectiveOrchestration': '1e3b2e55afac2b5fc5d57b79d6bc4cd367b9556b6b69bc65b9d87d49f4a946e5',
    'flat-10 subtrees': 'd55a5827d219038ceb776659e4088481408b0628c6f565881b3c57900ba2259e',
    'flat-10 GET /api/agents/:name': 'e0129f4e359f972a87210cb9d0b92573ab01e758682241dfd45c9f3d0675c325',
    'flat-10 provider agent counts': '45d785ed73fbbd4ce45955f3faaa8a083a4e440859f2570872c12a5c6196d533',
    'star-10 listAgents': '0796e35bf93d30f0ca8b9458461fafbde0a07beb9f2a5a665efff11caf1797c0',
    'star-10 main': '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b',
    'star-10 GET /api/agents': 'e4f11cc1c0b4ced5918d89a75657476d146e0f1e3380f9e8be70f01c84768c4a',
    'star-10 GET /api/agents without agents:read': '5bdbe23428f1fad7be92713067133f14fa926a615b7b17da0fccac37c83c934c',
    'star-10 effectiveOrchestration': 'b63e8df7b9045e42d0b67f9af530adb9c3760a607490ed9b60e96ff728843f04',
    'star-10 subtrees': '4e80be7a5ba2dea33b6eb418d1d2dd608a48cc618480116cc439db684ede53a5',
    'star-10 GET /api/agents/:name': 'e01dc3e18e50e16a7ed237f250d563ccee734a2ea48ecde1c097cc2666ea0fa4',
    'star-10 provider agent counts': '45d785ed73fbbd4ce45955f3faaa8a083a4e440859f2570872c12a5c6196d533',
    'chain-10 listAgents': '06f73d42bd2c2ba035d38f1c88cc936187b5aa4d0430b8a8d40eef0a4fcc2844',
    'chain-10 main': 'b3ab4dc2c18a7286760593bff42ab5e80872ab91b8049d6e744f385d05047e4a',
    'chain-10 GET /api/agents': '8841c4dea85f2a20c8bf63dca81f8ac8e3bc1a5a30065e366866641d2b4c2eb2',
    'chain-10 GET /api/agents without agents:read': '23d8d2a72907dd79f650b6bf5b2e5f78aae01c9767270cef06b6ab6330a54cae',
    'chain-10 effectiveOrchestration': '06cb4a41f9ed9a3d76b03600f122b2008bfda0749a50fbf9a537ed1f7ca8d960',
    'chain-10 subtrees': '52aa8620577e7cf3f1348f57f582683da3f0d694d5129ec2b21760cdb1fafb0d',
    'chain-10 GET /api/agents/:name': '53068d1feb0b089a32442ced8b70d1ae6437d8ea2cb231d9d03867dc1919da5d',
    'chain-10 provider agent counts': '45d785ed73fbbd4ce45955f3faaa8a083a4e440859f2570872c12a5c6196d533',
    'flat-100 listAgents': '8214c1a193d6179db4ab87831238e780cfdbecba9b72f3fa01f3be306664e870',
    'flat-100 main': '95cda8997bf3c915ab0fa5107fe17951be6c8be82ca71e8b530b51731875a2df',
    'flat-100 GET /api/agents': '62e1b86e94d59eea532f488036ea34b58ac53045ac4ecccc4d2be454c72a5e1c',
    'flat-100 GET /api/agents without agents:read': '18e5933bae0f0779beb0702b2673db08177a9b9c7e9e77bce6d17b7c0b18d3ae',
    'flat-100 effectiveOrchestration': '6d2ce7bb7f6ab94243b8c206b81f3088df73c6101a2966940b39646c593b43b6',
    'flat-100 subtrees': 'f4b7058ac0b09042a9d2833dc5c88c360278bb6222b0b4fb15a79ad0ca4f115e',
    'flat-100 GET /api/agents/:name': '6204911ff138bb6e38921a0216cfb8d434724baf806a8f1e855a412c391369e6',
    'flat-100 provider agent counts': '63eb56da2a62db6f0288c43db23c2cea475eafa8903e124a5649e21d7dccb556',
    'star-100 listAgents': '794de0ba0bf1c7d73122e6ca9640e4e4945db8eccc980102af90f6142654b893',
    'star-100 main': '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b',
    'star-100 GET /api/agents': '811b7655a48bb1b76b70bff441cc745f5b6287ab180b1904e0e0350a8d5ab047',
    'star-100 GET /api/agents without agents:read': 'dd53aab8ad07708ed06b38b816244c2d94d19585b36c558bc98b257ba989ddd1',
    'star-100 effectiveOrchestration': 'b6777758ac0a412242daa9a594f3d52fbd994b714157c07f2a6b85fe43875985',
    'star-100 subtrees': '3bcc34b33b906d681d62ee189107c915f34d41dc6349259469b2cc98fa798a34',
    'star-100 GET /api/agents/:name': 'c3be866c2b675a97c2a936cd2cce9771856fad20250ee4fe3dcb18a97371f040',
    'star-100 provider agent counts': '63eb56da2a62db6f0288c43db23c2cea475eafa8903e124a5649e21d7dccb556',
    'chain-100 listAgents': 'c9a33ac0bca3302d92190cbf5f45e6ceee76bf8c904c60478c9e52822e0ac5c1',
    'chain-100 main': 'b3ab4dc2c18a7286760593bff42ab5e80872ab91b8049d6e744f385d05047e4a',
    'chain-100 GET /api/agents': '7bbd13ce38a24f95a21b27a00b8c591e7743dc9fb0103fdb893d6d81fef476ba',
    'chain-100 GET /api/agents without agents:read': 'b6051f20801d3c1b54688dee6cef3bd10fb4da042c505db179e70eb6ab063f7e',
    'chain-100 effectiveOrchestration': 'e27c5256962934f201c42aa89e97f41cab59e7122a3fae23ff7244ff4edf82be',
    'chain-100 subtrees': '4825d6ec6a7ae5b32c8187fc34a3cb6de9ffa6b29d5bd3ea25a9870e629ba93c',
    'chain-100 GET /api/agents/:name': 'dd72a1264e6644b22d994cde7850a4da3d5114570437cee23d5554df15d3c155',
    'chain-100 provider agent counts': '63eb56da2a62db6f0288c43db23c2cea475eafa8903e124a5649e21d7dccb556',
  });
});

test('GET /api/agents/active answers stay the same, for the operator and for one account', async () => {
  assert.deepEqual(await activeAnswers(), {
    '20 agents, 500 missions operator': '317949b4ec24bbbf53d7728ba2b31ba4b14a060e77b4832843e89f7fcbbb370c',
    '20 agents, 500 missions alex': '7b361c92493d5bf43a86ae0673218cada5e0c332064eff0f7832d2f637a3b113',
    '20 agents, 500 missions, mixed operator': 'ef1f675ca59dc8d58b5963ec5a586029a9367518c38c90eae0a4492bfb83e3d6',
    '20 agents, 500 missions, mixed alex': '9fab19b1254a55c9805a2b1dadf678922bda64a41eee3e904359489920f8192f',
    '100 agents, 100 missions operator': '84d068d47041ad487fed3b9e875fa15593ba3cae1c1b39a018f5c75f2687aefb',
    '100 agents, 100 missions alex': '9379b7326e19a7cfea79d60b6b48c423a72b75edcd40fbab4a557274a98eb60f',
    '13 agents, 180 missions, mixed operator': '2af692a21b15dff9f2426eb6a42d6aad1164f4633fa8b4ad63ab6dacd257ce26',
    '13 agents, 180 missions, mixed alex': '27aa5432d2d7aca8cc3a293ef90d148e6d2ac294122628ca8db82e82c1d70f64',
  });
});
