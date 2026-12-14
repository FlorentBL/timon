
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Function: apiError()

> **apiError**(`code`, `message`, `params?`): [`ApiErrorBody`](../interfaces/ApiErrorBody.md)

`res.status(404).json(apiError('mission_not_found', 'mission not found'))`.

A malformed code throws: it is a programming error, and failing on the first
call in a test beats an error no language can ever translate. Params that are
neither a string nor a finite number are dropped rather than sent as `null`.

## Parameters

### code

`string`

### message

`string`

### params?

`Record`\<`string`, `unknown`\>

## Returns

[`ApiErrorBody`](../interfaces/ApiErrorBody.md)
