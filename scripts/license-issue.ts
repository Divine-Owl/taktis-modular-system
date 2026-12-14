import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LicenseClaims } from '../src/core/license/license';
import { signLicense } from '../src/core/license/license';

const args = process.argv.slice(2);
function flag(name: string, fallback?: string): string {
  const at = args.indexOf(`--${name}`);
  if (at === -1) {
    if (fallback !== undefined) return fallback;
    throw new Error(`--${name} is required`);
  }
  return args[at + 1];
}

function optionalFlag(name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const value = args[at + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`--${name} requires a value`);
  }
  return value;
}

const claims = JSON.parse(readFileSync(resolve(flag('claims')), 'utf8')) as LicenseClaims;
const installId = optionalFlag('install-id');
if (installId) {
  claims.installId = installId;
}
const privateKey = readFileSync(resolve(flag('private')), 'utf8');
const signed = signLicense(claims, privateKey);
const out = resolve(flag('out', 'license.json'));
writeFileSync(out, `${JSON.stringify(signed, null, 2)}\n`);
console.log(`license written to ${out}`);
