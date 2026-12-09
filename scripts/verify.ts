import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

const steps: Array<{ name: string; command: string[] }> = [
  { name: 'deps', command: ['run', 'deps'] },
  { name: 'typecheck', command: ['run', 'typecheck'] },
  { name: 'boundaries', command: ['run', 'boundaries'] },
  { name: 'test', command: ['test'] },
  { name: 'build', command: ['run', 'build'] },
];

for (const step of steps) {
  const started = Date.now();
  const result = spawnSync('npm', step.command, { cwd: root, stdio: 'inherit' });
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  if (result.status !== 0) {
    console.error(`\nverify: ${step.name} failed after ${elapsed}s`);
    process.exit(result.status ?? 1);
  }
  console.log(`verify: ${step.name} ok (${elapsed}s)`);
}

console.log('verify: all steps passed');
