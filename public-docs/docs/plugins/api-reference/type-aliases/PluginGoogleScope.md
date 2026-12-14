
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginGoogleScope

> **PluginGoogleScope** = `"gmail.readonly"` \| `"gmail.compose"` \| `"gmail.modify"` \| `"calendar.calendarlist.readonly"` \| `"calendar.events.freebusy"` \| `"calendar.events.readonly"` \| `"calendar.events"` \| `"drive.readonly"` \| `"drive.file"`

A scope a plugin may declare, in Google's short form (the part after
`https://www.googleapis.com/auth/`). Only the scopes on Timon's consent
screen: never `mail.google.com/`, `gmail.settings.basic` nor `drive`.
