import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? '.license');
mkdirSync(dir, { recursive: true });
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
writeFileSync(join(dir, 'private.pem'), privatePem, { mode: 0o600 });
writeFileSync(join(dir, 'public.pem'), publicPem);
console.log(`private: ${join(dir, 'private.pem')}`);
console.log(`public:  ${join(dir, 'public.pem')}`);
console.log('copy the public PEM into src/core/license/public-key.ts at build time');
