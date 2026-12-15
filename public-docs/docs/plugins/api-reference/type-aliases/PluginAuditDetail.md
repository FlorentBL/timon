
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAuditDetail

> **PluginAuditDetail** = [`PluginAccountOperation`](PluginAccountOperation.md) & `object`

API 31 — what changed, kept on the audit line: `before` and `after`, each at
most 32 fields named like identifiers, the whole at most 8 KB. A field whose
name says secret (`password`, `token`, `code`, `hash`, `key`, `secret`,
`cookie`, `credential`, `salt`, `otp`, `pin`… in any case or spelling) is
refused with the call. Never put a credential under another name: every
superadmin reads the log, and backups copy it.

## Type Declaration

### after?

> `optional` **after?**: `Record`\<`string`, [`PluginAuditValue`](PluginAuditValue.md)\>

### before?

> `optional` **before?**: `Record`\<`string`, [`PluginAuditValue`](PluginAuditValue.md)\>
