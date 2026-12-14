
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: ImageAttachment

> **ImageAttachment** = `object`

A pasted / attached image accompanying a user turn. `media_type` is
 the MIME (image/png, image/jpeg, …), `data` is base64-encoded
 contents (no `data:` prefix). Claude forwards these inline over
 stream-json; codex writes them to temporary files and passes them
 via `-i <FILE>` at spawn (every codex turn re-spawns via buildSpawn,
 so both initial and resume are covered).

## Properties

### data

> **data**: `string`

***

### media\_type

> **media\_type**: `string`
