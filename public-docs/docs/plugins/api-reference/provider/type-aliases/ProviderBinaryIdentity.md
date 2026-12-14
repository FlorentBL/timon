
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderBinaryIdentity

> **ProviderBinaryIdentity** = `object`

A program's own words about itself: what it prints for `args` must match `pattern`. Choose arguments
that only print (a version, a help line) — never one that signs in, opens a session or writes.

## Properties

### args?

> `readonly` `optional` **args?**: readonly `string`[]

Default `['--version']`. At most 4, plain words (no shell runs them).

***

### expected?

> `readonly` `optional` **expected?**: `string`

How a person knows the right program, for the refusal: "Cursor's agent CLI".

***

### pattern

> `readonly` **pattern**: `string`

A regular expression (its source, at most 200 characters), tested on stdout and stderr together; `^` and `$` match a
line. A test that runs past 250 ms (a pattern that backtracks without end) is stopped and the program refused.
