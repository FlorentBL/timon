---
type: added
---
Plugins: a mission that only reads can leave a few messages in the inbox of the agents its plugin lists, marked as outside content (`readOnly: { agentMessages }`, plugin API 35). From a background job, the messages go to the account that accepted it in Timon, for the agents it was shown.
