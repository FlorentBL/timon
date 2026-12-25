# @timon-ai/plugin-check

The checks a [Timon](https://timon-ai.com) plugin package goes through before it
is shared: the rules behind `timon plugin check`, as a library. Run them in your
plugin's CI, or on an archive before you publish it.

- **Offline and read-only.** No network, no Timon home, no daemon. The plugin's
  code is never run.
- **Confined to the package folder.** A file whose path or link leads outside
  the folder is reported (`outside-folder`) and never read.
- **No dependency.** Node's built-ins only, Node 20 or later.

## Usage

```js
import { checkPlugin } from '@timon-ai/plugin-check';

const { ok, findings } = await checkPlugin('./my-plugin');
for (const f of findings) {
  console.log(f.level, f.code, f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : '', f.message);
}
process.exitCode = ok ? 0 : 1;
```

Each finding is `{ level, code, message, file?, line? }`:

| Field | Meaning |
|---|---|
| `level` | `error` blocks the package, `warning` should be fixed or justified, `info` is left to a person (the manual checks) or was justified |
| `code` | the rule, stable across versions: `machine-path`, `packed-env`, `entry`, `outside-folder`… |
| `file` | relative to the package folder, `/`-separated on every system |
| `line` | 1-based, when the finding points at a line |

`ok` is `true` when no finding is an error.

### An unpacked archive

To check what a `.tgz` really ships, unpack it and point the check at its
`package/` folder with `archive: true`: every file in it counts as shipped, and
npm is not asked.

```js
const result = await checkPlugin('./unpacked/package', { archive: true, strict: true });
```

### Options

| Option | Effect |
|---|---|
| `strict` | every warning becomes an error |
| `deny` | words of your own (name, handle, domain): each one found in the shipped files is an error |
| `archive` | the folder is an unpacked archive |
| `pack` | lists the files `npm pack` would ship; see `createNpmPackLister` |
| `manifest`, `signature`, `engine` | judges only Timon holds: the manifest reader, the signature check, the Node range of the daemon |

Without `pack`, the shipped files are read from the `files` field of
`package.json`, with a warning that says so. To ask npm itself, give it a way to
run a program, without a shell:

```js
import { execFile } from 'node:child_process';
import { checkPlugin, createNpmPackLister } from '@timon-ai/plugin-check';

const pack = createNpmPackLister((command, args, opts) => new Promise((resolve, reject) => {
  execFile(command, args, { ...opts, shell: process.platform === 'win32' }, (err, stdout, stderr) => {
    if (err && err.code === 'ENOENT') return reject(err);
    resolve({ code: typeof err?.code === 'number' ? err.code : err ? 1 : 0, stdout, stderr });
  });
}));
const result = await checkPlugin('./my-plugin', { pack });
```

The lister runs `npm pack --dry-run` on a copy of the folder whose `package.json`
has no `scripts`, so no `prepare` script of the plugin runs.

Without `manifest`, the `timon` manifest is not validated (an `info` finding says
so) and the rules that read it (README hosts and programs, assets, install sheet)
are skipped: Timon validates the manifest when the plugin is installed. Without
`signature`, a `SIGNATURE` file is reported as not verified.

### The full report

`checkPluginFolder(dir, options)` returns the report `timon plugin check`
prints: findings, justified findings, the shipped files, the install sheet and
the manual checks. `formatCheckReport(report)` renders it as text, one line per
finding.

## Justifying a finding

A finding that is legitimate is justified on its line, or the line above, with a
reason:

```js
const DEFAULT_URL = 'http://localhost:11434'; // timon-check: Ollama's documented default, editable in settings
```

It then comes back as an `info` finding, with its reason.

## Documentation

The rules and what to do about each one:
[Distributing a plugin](https://docs.timon-ai.com/plugins/distribution).

## Licence

MIT. See [LICENSE](LICENSE).
