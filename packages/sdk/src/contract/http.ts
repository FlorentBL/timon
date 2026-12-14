// The only package type the contract names. A structural interface would narrow what a
// TypeScript plugin compiles against (`req.body` typed `unknown` rather than `any`, no
// `route()` or `param()`): a break of the public contract. So the contract keeps Express's
// type, and the package declares `@types/express` as a type dependency. A structural
// `PluginRouter` belongs to a future API version.
/**
 * What `ctx.router()` returns: an Express router, so a plugin writes its
 * routes with the API every Node developer knows. Its types come from
 * `@types/express`, a dependency of this package.
 */
export type { Router } from 'express';
