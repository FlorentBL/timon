
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: UsageWindow

> **UsageWindow** = `object`

ACCOUNT quota consumption (not the mission's), as reported by the
provider. `windows` is deliberately an open dictionary: the keys
(`five_hour`, `seven_day`, …) belong to the provider's vocabulary and are
not frozen in the type — a dialect that exposes other windows adds them
without touching this definition, and the UI iterates over what it gets.

`utilization` is a PERCENTAGE in [0, 100], not a 0..1 ratio.

`group`: the quota group this window measures, for a provider whose account
holds several independent reserves (one per family of models). An opaque id
the provider chooses, shared by every window of the group and by
`AccountUsage.modelGroups`. Absent: the window speaks for the whole account.

## Properties

### group?

> `optional` **group?**: `string`

***

### resets\_at

> **resets\_at**: `string`

***

### utilization

> **utilization**: `number`
