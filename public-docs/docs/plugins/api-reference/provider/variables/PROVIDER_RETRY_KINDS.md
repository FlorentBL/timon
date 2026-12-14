
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Variable: PROVIDER\_RETRY\_KINDS

> `const` **PROVIDER\_RETRY\_KINDS**: readonly \[`"transport"`, `"rate_limit"`, `"overloaded"`, `"server"`\]

What the provider is retrying against. `rate_limit` is a short throttle the
 provider absorbs itself, not the quota wall `rateLimitFromEvent` detects.
