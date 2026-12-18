
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: HOST\_REQUEST\_COMPLETE

> `const` **HOST\_REQUEST\_COMPLETE**: `"host_request_complete"` = `'host_request_complete'`

Normalized event type for the notification that the external step of a `url`
mode elicitation is over (MCP `notifications/elicitation/complete`): the
person went through the page they were sent to. It names the elicitation by
the id the request carried (`elicitationId`), NOT by `requestId`. The daemon
marks the card done; it answers nothing, the person still answers the card.
A daemon that predates this event stores it as a raw event: the card stays
as it was.
