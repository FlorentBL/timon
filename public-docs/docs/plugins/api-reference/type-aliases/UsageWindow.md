
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: UsageWindow

> **UsageWindow** = `object`

ACCOUNT quota consumption (not the mission's), as reported by the
provider. `windows` is deliberately an open dictionary: the keys
(`five_hour`, `seven_day`, …) belong to the provider's vocabulary and are
not frozen in the type — a dialect that exposes other windows adds them
without touching this definition, and the UI iterates over what it gets.

`utilization` is a PERCENTAGE in [0, 100], not a 0..1 ratio.

## Properties

### resets\_at

> **resets\_at**: `string`

***

### utilization

> **utilization**: `number`
