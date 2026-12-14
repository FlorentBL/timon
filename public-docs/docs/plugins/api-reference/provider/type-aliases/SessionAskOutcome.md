
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SessionAskOutcome

> **SessionAskOutcome** = \{ `answered`: `true`; `answers`: `Readonly`\<`Record`\<`string`, [`SessionAnswer`](SessionAnswer.md)\>\>; \} \| \{ `answered`: `false`; `reason`: `string`; \}

The outcome of a card. `answered: false` covers every way it ends without an
answer: the person closed it, the mission runs unattended (nobody may be
asked: `reason` says who to ask instead), the card could not be shown
(`reason` names the defect), the wait ended or was aborted. `reason` is
written for the agent and never carries a secret.
