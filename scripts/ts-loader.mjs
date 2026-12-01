import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function tryResolveCandidates(candidates, context, nextResolve) {
  for (const candidate of candidates) {
    try {
      return nextResolve(candidate, context);
    } catch {
      // try next candidate
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const basePath = path.resolve(process.cwd(), 'src', specifier.slice(2));
      const baseUrl = pathToFileURL(basePath).href;
      const resolved = tryResolveCandidates(
        [baseUrl, `${baseUrl}.ts`, `${baseUrl}/index.ts`, `${baseUrl}.tsx`],
        context,
        nextResolve,
      );
      if (resolved) return resolved;
    }

    if (specifier.startsWith('next/') && !specifier.endsWith('.js')) {
      const resolved = tryResolveCandidates([`${specifier}.js`], context, nextResolve);
      if (resolved) return resolved;
    }

    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        !specifier.endsWith('.ts') &&
        !specifier.endsWith('.tsx') &&
        !specifier.endsWith('.js') &&
        !specifier.endsWith('.mjs')
      ) {
        const resolved = tryResolveCandidates(
          [`${specifier}.ts`, `${specifier}/index.ts`, `${specifier}.tsx`],
          context,
          nextResolve,
        );
        if (resolved) return resolved;
      }
      throw err;
    }
  },
});
