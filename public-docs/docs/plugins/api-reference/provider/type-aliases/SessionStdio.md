
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: SessionStdio

> **SessionStdio** = `object`

The two pipes a driver speaks over. A `ChildProcess` satisfies it, and so
 does a pair of `PassThrough`s — which is how a driver is tested without an
 agent.

## Properties

### stdin

> `readonly` **stdin**: `Writable`

***

### stdout

> `readonly` **stdout**: `Readable`
