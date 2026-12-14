
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderAccountOsCredentialHold

> **ProviderAccountOsCredentialHold** = `"signing-in"` \| `"unfenced"` \| `"in-use"`

`signing-in`: a sign-in flow runs on the account, its CLI may rewrite the entry.
`unfenced`: the launch runs outside the fence (or none is being prepared): its CLI updates the
keychain itself, there is nothing to move. `in-use`: another process Timon launched runs on the
account outside the fence, or inside one that lets it write the keychain, and may rewrite the
entry at any moment.
