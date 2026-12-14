
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: UNVERIFIED\_SUBJECTS

> `const` **UNVERIFIED\_SUBJECTS**: readonly \[`"session"`, `"mcp"`, `"permissions"`, `"sign-in"`, `"models"`, `"extension-requests"`, `"credential-dirs"`, `"binary-identity"`\]

The subjects a provider may mark as unverified: written from the vendor's documentation, its test
fixtures reconstructed rather than recorded. Closed list, so the screens can word each one.
  - `session`: the protocol as a whole (handshake, turns) — nothing ran against the real program;
  - `mcp`: Timon's MCP servers handed through the session reach the agent's tools;
  - `permissions`: the agent's permission requests and their answers;
  - `sign-in`: how it signs in and what it says when signed out;
  - `models`: the model list and the switch between models;
  - `extension-requests`: the agent's own blocking requests (`extensionRequests`);
  - `credential-dirs`: the folders declared as its sign-in folders;
  - `binary-identity`: what its program prints about itself.
