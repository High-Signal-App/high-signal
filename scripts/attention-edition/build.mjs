import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const destination = process.argv[2];
if (!destination) throw new Error('Supply a directory for the standalone checker bundle');

// Use the esbuild version locked by the reader's tsx dependency.
const readerRequire = createRequire(resolve(repo, 'apps/reader/package.json'));
const { build } = createRequire(readerRequire.resolve('tsx'))('esbuild');

const options = {
  platform: 'node',
  target: 'node22',
  format: 'esm',
  bundle: true,
  banner: {
    js: "import {createRequire as __createRequire} from 'node:module'; const require=__createRequire(import.meta.url);",
  },
};

// The reader's native tsx entry uses createRequire to load two CommonJS
// workspace packages. Make those literal imports visible to the bundler,
// and exclude the producer CLI when embedding its exported captureBrief().
const captureLibrary = {
  name: 'capture-brief-library',
  setup(builder) {
    builder.onLoad({ filter: /\/apps\/reader\/scripts\/capture-brief\.ts$/ }, async ({ path }) => {
      const source = await readFile(path, 'utf8');
      const loader = 'const require = createRequire(import.meta.url);';
      const cli =
        'if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {';
      if (!source.includes(loader) || !source.includes(cli)) {
        throw new Error('Reader module entry changed; check its bundling contract');
      }
      return {
        contents: source.replace(loader, '').replace(cli, 'if (false) {'),
        loader: 'ts',
        resolveDir: dirname(path),
      };
    });
  },
};

await mkdir(destination, { recursive: true });
await build({
  ...options,
  entryPoints: [resolve(here, 'shadow-edition.ts')],
  outfile: resolve(destination, 'shadow-edition.mjs'),
  plugins: [captureLibrary],
});
await build({
  ...options,
  entryPoints: [resolve(repo, 'scripts/replay-local-attention.ts')],
  outfile: resolve(destination, 'replay-local-attention.mjs'),
});
await build({
  ...options,
  entryPoints: [resolve(repo, 'scripts/verify-local-attention.ts')],
  outfile: resolve(destination, 'verify-local-attention.mjs'),
});
await copyFile(
  resolve(repo, 'apps/reader/scripts/edition-checksums.mjs'),
  resolve(destination, 'edition-checksums.mjs')
);
await copyFile(
  resolve(here, 'attention-edition-check.py'),
  resolve(destination, 'attention-edition-check.py')
);
