import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        !specifier.endsWith('.ts') &&
        !specifier.endsWith('.js') &&
        !specifier.endsWith('.mjs')
      ) {
        try {
          return nextResolve(`${specifier}.ts`, context);
        } catch {
          // fall through to original error
        }
      }
      throw err;
    }
  },
});
