import { build } from 'esbuild';
const bundle = await build({
  stdin: { contents: "export * from './src/game';export * from './src/config'", resolveDir: process.cwd() },
  bundle: true,
  format: 'esm',
  write: false,
});
export const { createGame, step, CONFIG } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')
);
