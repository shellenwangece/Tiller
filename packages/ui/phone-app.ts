// `virtual:tiller-phone-app`: src/readonly/client/main.ts and all it needs as one script in a string, for the phone page
// that must carry everything inside itself (REQ-550). Used by the UI build and by its tests.
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const ID = 'virtual:tiller-phone-app';
const entry = fileURLToPath(new URL('./src/readonly/client/main.ts', import.meta.url));

export const phoneApp = () => ({
  name: 'tiller-phone-app',
  resolveId: (id: string) => (id === ID ? `\0${ID}` : undefined),
  load: async (id: string) => {
    if (id !== `\0${ID}`) return undefined;
    const out = await build({ configFile: false, publicDir: false, logLevel: 'error', root: fileURLToPath(new URL('.', import.meta.url)), build: { write: false, minify: true, target: 'es2022', lib: { entry, formats: ['iife'], name: 'tillerPhoneApp' } } });
    const chunk = (Array.isArray(out) ? out : [out]).flatMap((o) => ('output' in o ? o.output : [])).find((o) => o.type === 'chunk');
    if (!chunk || chunk.type !== 'chunk') throw new Error('the phone page\'s script was not built');
    return `export default ${JSON.stringify(chunk.code)};`;
  },
});
