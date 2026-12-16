
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: HOST\_REQUEST

> `const` **HOST\_REQUEST**: `"host_request"` = `'host_request'`

Normalized event type for a request the agent's CLI makes to its HOST and
waits on: it holds its turn until `Backend.answerHostRequest` answers it.
Generic on purpose: `kind` says which request, and a kind the daemon does not
know is declined at once (the CLI must never hang on a request nobody reads).

Never persisted as is: the daemon turns it into its own record (for an
elicitation, the card the user answers and its audit line).
