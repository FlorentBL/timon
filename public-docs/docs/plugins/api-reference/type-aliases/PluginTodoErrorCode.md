
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginTodoErrorCode

> **PluginTodoErrorCode** = `"invalid"` \| `"not_found"` \| `"conflict"` \| `"forbidden"`

`code` of the error the TO DO facade throws on a refused input.
 `forbidden`: an extension refused its field (outcomes switched off), or —
 with `reason: 'spawn_policy'` — a promotion with nobody in front (a job, a
 webhook delivery, an event handler) that the operator has not approved.
 A refused attachment is `invalid` with `reason` set to
 `attachment_type_refused`, `attachment_content_mismatch`,
 `attachment_too_large`, `attachment_quota` or `attachment_invalid`.
