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
    'flat-10 listAgents': '41e649d42a6cfea593994656588f057b14bc385b967dd116b7597b138f088b54',
    'flat-10 main': '95cda8997bf3c915ab0fa5107fe17951be6c8be82ca71e8b530b51731875a2df',
    'flat-10 GET /api/agents': 'ba02d18be0f783eef8cb5c87c8cbd41ef95b3bf72d1812850c4c8637594be820',
    'flat-10 GET /api/agents without agents:read': '1609a8ad3c617dbf995e3d10e42d13f91ff85d29c228c804900e15b0b157e24e',
    'flat-10 effectiveOrchestration': '1e3b2e55afac2b5fc5d57b79d6bc4cd367b9556b6b69bc65b9d87d49f4a946e5',
    'flat-10 subtrees': 'd55a5827d219038ceb776659e4088481408b0628c6f565881b3c57900ba2259e',
    'flat-10 GET /api/agents/:name': '8e7f2a1d10e899736fcd142115d48a95c91c34fa2b8aa0f0bebeced5db86c4af',
    'flat-10 provider agent counts': '45d785ed73fbbd4ce45955f3faaa8a083a4e440859f2570872c12a5c6196d533',
    'star-10 listAgents': '5a7c7bd1aac3571b8512a62ab09a8d69407c33de02c9731bb6a81107b4923576',
    'star-10 main': '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b',
    'star-10 GET /api/agents': 'a187dec48fc6484ae4b03d00c7a5e1551b9e3eb51c12680484dd4c4d9c76ba4e',
    'star-10 GET /api/agents without agents:read': '5bdbe23428f1fad7be92713067133f14fa926a615b7b17da0fccac37c83c934c',
    'star-10 effectiveOrchestration': 'b63e8df7b9045e42d0b67f9af530adb9c3760a607490ed9b60e96ff728843f04',
    'star-10 subtrees': '4e80be7a5ba2dea33b6eb418d1d2dd608a48cc618480116cc439db684ede53a5',
    'star-10 GET /api/agents/:name': '7db74463f9fd7b0b1377bce196b712a62eb9cfb769660db2079ff49fbfbe99f9',
    'star-10 provider agent counts': '45d785ed73fbbd4ce45955f3faaa8a083a4e440859f2570872c12a5c6196d533',
    'chain-10 listAgents': '2b57ee76aa8d22b6b27578479fc39919a369a07e70c658df895f83770e6c5c07',
    'chain-10 main': 'b3ab4dc2c18a7286760593bff42ab5e80872ab91b8049d6e744f385d05047e4a',
    'chain-10 GET /api/agents': '0cf9447a2a2420ba9f34ee427963e2535459ed3bb2601b952de013c65c57ff49',
    'chain-10 GET /api/agents without agents:read': '23d8d2a72907dd79f650b6bf5b2e5f78aae01c9767270cef06b6ab6330a54cae',
    'chain-10 effectiveOrchestration': '06cb4a41f9ed9a3d76b03600f122b2008bfda0749a50fbf9a537ed1f7ca8d960',
    'chain-10 subtrees': '52aa8620577e7cf3f1348f57f582683da3f0d694d5129ec2b21760cdb1fafb0d',
    'chain-10 GET /api/agents/:name': '234ac3e1b6ab480e6d6ce2e49937410b605e8955cd3c2520b8eb5c150fa5e0dd',
    'chain-10 provider agent counts': '45d785ed73fbbd4ce45955f3faaa8a083a4e440859f2570872c12a5c6196d533',
    'flat-100 listAgents': '7ae8b9562353b4f640b0177eafb64c0f345d4a6a4a6072fefcae68fb0af5c0c5',
    'flat-100 main': '95cda8997bf3c915ab0fa5107fe17951be6c8be82ca71e8b530b51731875a2df',
    'flat-100 GET /api/agents': 'a8785960fb1e12fae0c3b691f00de9ae7f98d897f92ab9c4e8e3d3602a822e67',
    'flat-100 GET /api/agents without agents:read': '18e5933bae0f0779beb0702b2673db08177a9b9c7e9e77bce6d17b7c0b18d3ae',
    'flat-100 effectiveOrchestration': '6d2ce7bb7f6ab94243b8c206b81f3088df73c6101a2966940b39646c593b43b6',
    'flat-100 subtrees': 'f4b7058ac0b09042a9d2833dc5c88c360278bb6222b0b4fb15a79ad0ca4f115e',
    'flat-100 GET /api/agents/:name': 'cf62a7a9fefef3cb501debe54fb4661e172837d1fb631bad834bcf13d7a57316',
    'flat-100 provider agent counts': '63eb56da2a62db6f0288c43db23c2cea475eafa8903e124a5649e21d7dccb556',
    'star-100 listAgents': 'e63c90e48dfc76d325d6321161edbfcefd9cd54e65b827bb070926fa121f0a40',
    'star-100 main': '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b',
    'star-100 GET /api/agents': '4c98aab67698e3dd76e6cecdc80cf4fb60884820c1a5512c06164f86fb7ccc99',
    'star-100 GET /api/agents without agents:read': 'dd53aab8ad07708ed06b38b816244c2d94d19585b36c558bc98b257ba989ddd1',
    'star-100 effectiveOrchestration': 'b6777758ac0a412242daa9a594f3d52fbd994b714157c07f2a6b85fe43875985',
    'star-100 subtrees': '3bcc34b33b906d681d62ee189107c915f34d41dc6349259469b2cc98fa798a34',
    'star-100 GET /api/agents/:name': '08cd025542ae8987c63503a1e3669bf9ebdd653efddf64200c58589d11aa68eb',
    'star-100 provider agent counts': '63eb56da2a62db6f0288c43db23c2cea475eafa8903e124a5649e21d7dccb556',
    'chain-100 listAgents': 'edcde7613ba9511175cbcfe2ef65565f1b39a77a7543c74e6853214b35a6535b',
    'chain-100 main': 'b3ab4dc2c18a7286760593bff42ab5e80872ab91b8049d6e744f385d05047e4a',
    'chain-100 GET /api/agents': '6a966b33dac6fcb181bbc53b6d0946f768a40f682d76d672ad4348329c1d7f9a',
    'chain-100 GET /api/agents without agents:read': 'b6051f20801d3c1b54688dee6cef3bd10fb4da042c505db179e70eb6ab063f7e',
    'chain-100 effectiveOrchestration': 'e27c5256962934f201c42aa89e97f41cab59e7122a3fae23ff7244ff4edf82be',
    'chain-100 subtrees': '4825d6ec6a7ae5b32c8187fc34a3cb6de9ffa6b29d5bd3ea25a9870e629ba93c',
    'chain-100 GET /api/agents/:name': 'a0821adddb3c1191fe93073b06a3c45be0968b11ffeb3004e9591b6091cb20dc',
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
