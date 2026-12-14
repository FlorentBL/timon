
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ProviderMedia

> **ProviderMedia** = `object`

Adopting into a turn the files a CLI produced.

## Methods

### adopt()

> **adopt**(`missionId`, `directory`, `sinceMs`): `Promise`\<readonly [`ProviderGeneratedMedia`](ProviderGeneratedMedia.md)[]\>

The pictures the CLI wrote into `directory` since `sinceMs`, copied into the
mission's chat. The daemon applies the ceilings (12 per turn, 25 MiB each), checks
the bytes (a real image, whatever the name), copies each file once, and refuses a
`directory` that is neither inside this mission's scratch folder nor its working
directory. Needs the mission to be running on a backend this plugin registered.

#### Parameters

##### missionId

`string`

##### directory

`string`

##### sinceMs

`number`

#### Returns

`Promise`\<readonly [`ProviderGeneratedMedia`](ProviderGeneratedMedia.md)[]\>

***

### adoptSync()

> **adoptSync**(`missionId`, `directory`, `sinceMs`): readonly [`ProviderGeneratedMedia`](ProviderGeneratedMedia.md)[]

`adopt`, answered at once. The hook that puts `generated_media` into a turn's `result` (`lifecycle.enrich`)
is synchronous — it runs on the line of the stream that carries the result — so it cannot await. The
mission's launch is still open then (the daemon closes it with the process, after the last line).

#### Parameters

##### missionId

`string`

##### directory

`string`

##### sinceMs

`number`

#### Returns

readonly [`ProviderGeneratedMedia`](ProviderGeneratedMedia.md)[]

***

### allowShow()

> **allowShow**(`missionId`, `directory`): `void`

Lets the agent show (`chat_show_media`) a file from `directory` of the mission's
scratch folder, as it can for its working directory. Forgotten with the mission.

#### Parameters

##### missionId

`string`

##### directory

`string`

#### Returns

`void`
