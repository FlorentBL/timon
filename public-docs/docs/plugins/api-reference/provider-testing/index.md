
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# @timon-ai/provider-testing

`@timon-ai/provider-testing` — the conformance bench a provider author runs on
their own dialect, from a recorded transcript to a green run (the guide "Add a
provider" walks through it).

A development dependency of your TESTS, never of your plugin: it carries a copy
of the daemon's provider runtime (session engine, codecs, ACP client) to drive
your dialect the way the daemon does, and that code is AGPL-3.0, with the plugin
exception. Your plugin itself depends on `@timon-ai/sdk` (MIT) alone, and gets
the runtime from `ctx.provider.runtime`.

The product's own providers pass the same checks: a green run here is the contract Timon applies, not a courtesy approximation of it.
From API 14 it also holds the bench of a dictation engine
(`dictationEngineChecks`, fake PCM, a fake engine).

```js
import { test } from 'node:test';
import { bindDialect, defineConformanceTests, lineProviderChecks, loadTranscript } from '@timon-ai/provider-testing';

const provider = bindDialect(myDialect, { id: 'my-llm', env: { MY_KEY: 'x' } });
defineConformanceTests(test, lineProviderChecks(provider, {
  transcript: loadTranscript('fixtures/turn.jsonl'),   // recorded from the real CLI
  sessionId: 'abc-123', cmd: 'my-cli', model: 'my-model-1',
}, { cwd: process.cwd() }));
```

## Type Aliases

- [AcpExtensionExpectation](type-aliases/AcpExtensionExpectation.md)
- [AcpModesExpectation](type-aliases/AcpModesExpectation.md)
- [AcpReplayPeer](type-aliases/AcpReplayPeer.md)
- [AcpScriptMessage](type-aliases/AcpScriptMessage.md)
- [AcpScriptStep](type-aliases/AcpScriptStep.md)
- [AcpSessionExpectation](type-aliases/AcpSessionExpectation.md)
- [BoundProfile](type-aliases/BoundProfile.md)
- [Chunking](type-aliases/Chunking.md)
- [ConformanceCheck](type-aliases/ConformanceCheck.md)
- [ConformanceContext](type-aliases/ConformanceContext.md)
- [DictationErrorEvent](type-aliases/DictationErrorEvent.md)
- [DictationExpectation](type-aliases/DictationExpectation.md)
- [DictationRun](type-aliases/DictationRun.md)
- [DictationRunOptions](type-aliases/DictationRunOptions.md)
- [FakeCli](type-aliases/FakeCli.md)
- [FakeCliOptions](type-aliases/FakeCliOptions.md)
- [FakeDictationEngine](type-aliases/FakeDictationEngine.md)
- [FakeDictationEngineOptions](type-aliases/FakeDictationEngineOptions.md)
- [FakeDictationSessionRecord](type-aliases/FakeDictationSessionRecord.md)
- [FakeHearing](type-aliases/FakeHearing.md)
- [LineExpectation](type-aliases/LineExpectation.md)
- [LoggedLine](type-aliases/LoggedLine.md)
- [ProviderContextOptions](type-aliases/ProviderContextOptions.md)
- [RemoteExpectation](type-aliases/RemoteExpectation.md)
- [ReplayResult](type-aliases/ReplayResult.md)
- [TestFn](type-aliases/TestFn.md)
- [TestProviderContext](type-aliases/TestProviderContext.md)

## Variables

- [CHUNKINGS](variables/CHUNKINGS.md)
- [DEFAULT\_MESSAGE](variables/DEFAULT_MESSAGE.md)
- [DEFAULT\_MISSION\_ID](variables/DEFAULT_MISSION_ID.md)
- [DEFAULT\_RESUME\_ID](variables/DEFAULT_RESUME_ID.md)
- [DEFAULT\_SYSTEM\_PROMPT](variables/DEFAULT_SYSTEM_PROMPT.md)
- [DICTATION\_ERROR\_CODES](variables/DICTATION_ERROR_CODES.md)
- [DICTATION\_SAMPLE\_RATE](variables/DICTATION_SAMPLE_RATE.md)
- [DICTATION\_TEXT\_MAX](variables/DICTATION_TEXT_MAX.md)
- [FAKE\_TOKEN\_REFERENCE](variables/FAKE_TOKEN_REFERENCE.md)
- [HOSTILE\_EVENTS](variables/HOSTILE_EVENTS.md)
- [MALFORMED\_JSON\_LINES](variables/MALFORMED_JSON_LINES.md)
- [MAX\_ARG\_STRLEN](variables/MAX_ARG_STRLEN.md)
- [NOT\_JSON\_LINES](variables/NOT_JSON_LINES.md)
- [providerRuntime](variables/providerRuntime.md)

## Functions

- [acpSessionChecks](functions/acpSessionChecks.md)
- [bindDialect](functions/bindDialect.md)
- [chunkPcm](functions/chunkPcm.md)
- [concatPcm](functions/concatPcm.md)
- [createAcpReplayPeer](functions/createAcpReplayPeer.md)
- [createFakeCli](functions/createFakeCli.md)
- [createFakeDictationEngine](functions/createFakeDictationEngine.md)
- [createProviderContext](functions/createProviderContext.md)
- [defineConformanceTests](functions/defineConformanceTests.md)
- [dialectConformance](functions/dialectConformance.md)
- [dialectDeclarationChecks](functions/dialectDeclarationChecks.md)
- [dictationEngineChecks](functions/dictationEngineChecks.md)
- [dictationEngineProblem](functions/dictationEngineProblem.md)
- [dictationEventProblem](functions/dictationEventProblem.md)
- [fakeRemoteHost](functions/fakeRemoteHost.md)
- [fakeUtterance](functions/fakeUtterance.md)
- [filesUnder](functions/filesUnder.md)
- [hugeLine](functions/hugeLine.md)
- [lineProviderChecks](functions/lineProviderChecks.md)
- [loadAcpScript](functions/loadAcpScript.md)
- [loadTranscript](functions/loadTranscript.md)
- [pcmToWav](functions/pcmToWav.md)
- [readWavPcm](functions/readWavPcm.md)
- [remoteProviderChecks](functions/remoteProviderChecks.md)
- [replayTranscript](functions/replayTranscript.md)
- [runDictation](functions/runDictation.md)
- [silencePcm](functions/silencePcm.md)
- [spawnOptions](functions/spawnOptions.md)
- [speechLikePcm](functions/speechLikePcm.md)
- [transcriptLines](functions/transcriptLines.md)
