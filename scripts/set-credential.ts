import { readFileSync } from 'node:fs';
import { getDatabase } from '../src/core/db/runtime';
import { saveCredentials } from '../src/core/integrations/credentials';

const [provider, file] = process.argv.slice(2);
if (!provider || !file) {
  console.log('usage: tsx scripts/set-credential.ts <provider> <credentials.json>');
  console.log('  credentials.json is an object of string values, for example {"apiKey": "..."}');
  process.exit(2);
}

let parsed: unknown;
try {
  parsed = JSON.parse(readFileSync(file, 'utf8'));
} catch (error) {
  console.log(`credential: cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
  console.log('credential: the file must contain a JSON object');
  process.exit(1);
}

const value: Record<string, string> = {};
for (const [name, secret] of Object.entries(parsed as Record<string, unknown>)) {
  if (typeof secret !== 'string' || secret.length === 0) {
    console.log(`credential: ${name} must be a non-empty string`);
    process.exit(1);
  }
  value[name] = secret;
}

saveCredentials(getDatabase(), provider, value);
console.log(`credential: saved provider=${provider} keys=${Object.keys(value).sort().join(',')}`);
