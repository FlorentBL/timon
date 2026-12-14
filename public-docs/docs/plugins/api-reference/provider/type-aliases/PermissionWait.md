
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PermissionWait

> **PermissionWait** = `object`

How long the driver waits for a permission answer.

## Properties

### signal?

> `readonly` `optional` **signal?**: `AbortSignal`

Aborted when the agent dropped the question (a stopped turn, an agent
 that cancelled its own dialog): the card is retired at once and the
 promise settles to a denial nobody reads. Absent = the card lives until
 it is answered or expires.
