import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isWatch = process.argv.includes('--watch');

const projectRoot = path.resolve(__dirname, '..');
const entryPoint = path.join(projectRoot, 'src', 'extension.ts');
const outFile = path.join(projectRoot, 'out', 'extension.js');

const sharedOptions = {
    entryPoints: [entryPoint],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: ['node20'],
    sourcemap: true,
    sourcesContent: false,
    logLevel: 'info',
    external: [
        'vscode',
        '@xenova/transformers',
        'onnxruntime-web',
        'onnxruntime-node'
    ]
};

if (isWatch) {
    const ctx = await esbuild.context(sharedOptions);
    await ctx.watch();
    console.log('esbuild: watching for changes...');
} else {
    await esbuild.build(sharedOptions);
}
