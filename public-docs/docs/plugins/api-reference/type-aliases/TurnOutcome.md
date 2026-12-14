
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: TurnOutcome

> **TurnOutcome** = `object`

How a turn ended, for flow control. Usage and the error flag ride on the
 emitted `result` event, not here.

## Properties

### stopReason

> `readonly` **stopReason**: `string`

The agent's own reason (`end_turn`, `cancelled`, …). Open on purpose.
