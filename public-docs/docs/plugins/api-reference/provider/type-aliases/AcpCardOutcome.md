
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AcpCardOutcome\<T\>

> **AcpCardOutcome**\<`T`\> = \{ `outcome`: `"answered"`; `value`: `T`; \} \| \{ `outcome`: `"unanswered"`; `reason`: `string`; \} \| \{ `outcome`: `"cancelled"`; \}

How a card ended:
  - `answered`: the person answered;
  - `unanswered`: no answer — they closed it, nobody may be asked on this
    mission (an unattended one: `reason` says who to ask instead), the card
    could not be shown (`reason` names why) — a sentence written for the agent;
  - `cancelled`: the agent stopped waiting (its turn was cancelled, the
    session ended); whatever is returned now is not read.

## Type Parameters

### T

`T`
