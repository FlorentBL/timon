
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAccountLinkLimits

> **PluginAccountLinkLimits** = `object`

What one link may do per sliding hour, and at once. Timon's ceilings are
the defaults: 20 starts (`missions.spawn` and `kanban.add` together), 60
messages (`missions.send` and `messages.send` together), 3 live missions it started. A request may only
lower them; a higher value is `invalid`. Past a ceiling, an action is
refused with `quota_exceeded` and has no effect.

## Properties

### runningMissions?

> `optional` **runningMissions?**: `number`

***

### sendsPerHour?

> `optional` **sendsPerHour?**: `number`

***

### spawnsPerHour?

> `optional` **spawnsPerHour?**: `number`
