import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';
const { outputFiles } = await build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  minify: true,
  write: false,
  outdir: 'dist',
});
const html = (await readFile('index.html', 'utf8'))
  .replace('</head>', () => '<style>' + outputFiles.find((f) => f.path.endsWith('.css')).text + '</style></head>')
  .replace(
    '<script type="module" src="/src/main.ts"></script>',
    () => '<script>' + outputFiles.find((f) => f.path.endsWith('.js')).text + '</script>',
  );
await mkdir('dist', { recursive: true });
await writeFile('dist/corridor-shooter.html', html);
