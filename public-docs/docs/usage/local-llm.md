---
title: Run a local model
sidebar_position: 13.5
---

A model that runs on your own machine (Qwen, Llama, Gemma and others, served by oMLX, llama.cpp, Ollama or LM Studio) can drive Timon agents. It is slower than a hosted model and has a smaller memory, so Timon offers a **Local LLM mode** that keeps its prompt and tool list short. This page shows how to set it up and how to size it for your machine.

## What you need

- A server that speaks the OpenAI chat API, on the machine itself or on another one you reach.
- [Pi](pi.md), the light agent CLI. Timon uses it for local models because it adds very little to the prompt.

## 1. Declare the model to Pi

Pi reads its providers from `~/.pi/agent/models.json`. Add yours:

```json
{
  "providers": {
    "my-server": {
      "baseUrl": "http://127.0.0.1:8000/v1",
      "api": "openai-completions",
      "apiKey": "$MY_SERVER_KEY",
      "compat": { "supportsDeveloperRole": false, "supportsReasoningEffort": false },
      "models": [
        {
          "id": "my-model",
          "name": "My model",
          "reasoning": false,
          "input": ["text"],
          "contextWindow": 32768,
          "maxTokens": 8192
        }
      ]
    }
  }
}
```

- `apiKey` is either the key itself or `$NAME`, read from the environment of the Timon service. Keep the file readable by you only.
- **`contextWindow` must match what your server really loads, and be larger than the prompt Timon sends** (see the sizes below). When the prompt does not fit, the model answers nothing at all, with no error. This is the first thing to check when a local agent replies with an empty message.

## 2. Create the agent

1. In the agent editor, pick the model under the **Pi** backend. A new agent on Pi starts with **Local LLM mode** switched on; the switch is in the LLM tab.
2. Write the few lines the agent needs in its system prompt. Timon adds nothing else: no preamble, global instructions, skills or memory. It does add three lines saying the agent runs in Timon, how to open more tools (`tool_list`, `tool_get`) and where the documentation is.

## 3. Choose a memory profile

**Settings → AI models → Local LLM** sets what an agent in this mode keeps. Pick the profile that fits your machine, then force a single option if you need to.

| Profile | For | Timon tools open at the start | Browser | Question forms | Pi's own context files | Titles |
|---|---|---|---|---|---|---|
| `compact` (default) | 32 GB | none | off | off | off | off |
| `balanced` | 64 GB | a few (to-do, agents, documentation, interface) | off | on | off | off |
| `wide` | 128 GB and more | most of them, including Kanban, missions, projects, memory and skills | on | on | on | on |

**Timon tools at start** can be set apart from the profile: `none`, `few` (the `balanced` set), `many` (the `wide` set) or `all`. Whatever is not open at the start, the agent can open itself with `tool_list` and `tool_get`.

## Size the prompt against your context

Measured with Qwen on a Mac with 32 GB, the prompt sent for a first message was about:

| Setting | Prompt (tokens) | First reply |
|---|---|---|
| `compact` | 2,000 to 3,000 | a few seconds |
| `compact`, short intro off | about 2,000 | a few seconds |
| `compact`, question forms on | about 4,000 | a few seconds |
| `balanced` | about 36,000 | about 2 minutes |
| `compact` with tools `all` | about 38,000 | about 1.5 minutes |
| `wide` | about 50,000 | about 2 minutes |

For comparison, the usual Timon prompt is about 45,000 tokens.

- The first reply of a session pays this reading once. The server then keeps it in its cache: the next messages of the same agent answer in 3 to 10 seconds, as long as the prompt does not change.
- Changing a profile, an option or the agent's system prompt changes the prompt: the next message reads it again.
- Every family of Timon tools open at the start costs several thousand tokens. A profile above `compact` needs a `contextWindow` of **64,000 tokens or more**, and `wide` or tools `all` **131,072**. On a 32 GB machine, a window that large also takes memory for the cache: stay on `compact` unless you have the room.

## Tips for a faster server

These apply to oMLX on a Mac; other servers have their own equivalents.

- Keep the prompt cache on disk (oMLX does by default) so it survives a restart of the server.
- Leave enough free memory: close heavy applications before a long session.

## What does not work yet

- A local model is not tested on every kind of task. Start with short, bounded missions and read what the agent does.
- A permission card (**Allow / Deny**) still appears for a command outside the project, as with any other agent. A mission nobody watches is refused it.
- Conversation titles are not generated in `compact` and `balanced`: Timon would need a second request on the local model.
