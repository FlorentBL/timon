
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: USAGE\_NOT\_SIGNED\_IN

> `const` **USAGE\_NOT\_SIGNED\_IN**: `"not_signed_in"`

Idle "no CLI session" from an account-usage probe.

Distinct from a transport failure: the probe exists, the operator simply
has not signed in. Callers must detect this by type or `code`, never by
comparing the English message.
