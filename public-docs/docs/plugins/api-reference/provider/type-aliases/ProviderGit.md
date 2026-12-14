
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderGit

> **ProviderGit** = `object`

The working tree of a mission, as far as git is concerned.

## Methods

### writableRoots()

> **writableRoots**(`cwd`): readonly `string`[]

The folders a sandboxed CLI has to be allowed to write for `git add` / `git commit` / a fast-forward to work
in `cwd`: the git directory and the common one (a linked worktree has both), and the main working tree when
`cwd` is a linked worktree. Resolved paths, existing folders only; empty outside a repository. The daemon
asks git itself — the only way to cover a normal repository, a worktree, a subfolder and an externalised
`.git` in one go — because a plugin has no way to run `git` and a root it named would widen a sandbox.

#### Parameters

##### cwd

`string`

#### Returns

readonly `string`[]
