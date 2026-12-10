---
type: fixed
---
A provider plugin's OpenAI Responses profile on the Codex provider, with a token its code refreshes at every launch, now runs missions instead of failing with "`codex` is never executable by a plugin", and a plugin profile that could never launch is refused at registration instead of appearing in the model picker (plugin API 28, `@timon-ai/sdk` and `@timon-ai/provider-testing` 0.28).
