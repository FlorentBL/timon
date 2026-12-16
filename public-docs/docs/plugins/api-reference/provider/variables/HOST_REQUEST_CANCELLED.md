
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: HOST\_REQUEST\_CANCELLED

> `const` **HOST\_REQUEST\_CANCELLED**: `"host_request_cancelled"` = `'host_request_cancelled'`

Normalized event type for a `host_request` the CLI stopped waiting on (its
own timeout, the tool call aborted): the daemon retires what it opened for
it (the elicitation card) and sends NO answer, since nothing reads it any
more. A later answer from the person is refused with a message. A daemon
that predates this event stores it as a raw event: the card then lasts until
its delay, as before.
