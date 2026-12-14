import {Converter} from 'typedoc';
/** Internal source comments are not public documentation. Only SDK-owned English TSDoc is retained. */
export function load(app) {
  app.converter.on(Converter.EVENT_RESOLVE_END, context => {
    for (const reflection of Object.values(context.project.reflections)) {
      // The SDK's sources, the plugin contract and the provider contract included, are written for a
      // plugin author (`sdk-publish.test.ts` refuses an internal note in what tsc emits). The provider
      // bench is its own package; the daemon modules it carries keep their comments out.
      const owned = reflection.sources?.some(source => {
        const file = source.fullFileName?.replaceAll('\\', '/') ?? '';
        return file.includes('/packages/sdk/') || file.includes('/packages/provider-testing/');
      });
      // The project's own comment is the entry point's @packageDocumentation, written in the SDK.
      if (!owned && !reflection.isProject()) reflection.comment = undefined;
      reflection.sources = undefined;
    }
  });
}
