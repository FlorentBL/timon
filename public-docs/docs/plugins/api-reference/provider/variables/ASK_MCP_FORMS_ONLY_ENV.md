
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: ASK\_MCP\_FORMS\_ONLY\_ENV

> `const` **ASK\_MCP\_FORMS\_ONLY\_ENV**: `"TIMON_ASK_FORMS_ONLY"` = `'TIMON_ASK_FORMS_ONLY'`

Set to `1` in the server's environment by every dialect whose harness does
NOT call `request` itself: the tool then stays out of `tools/list`. A model
that reads "ask the UI for permission" next to the forms picks it to "open a
permission request", and no harness is there to give it a meaning.

The default is the other way — `request` listed — because the script is read
from the install directory at every spawn: a daemon not restarted yet runs
the new script with the old environment, and claude's
`--permission-prompt-tool` must still find its tool.
