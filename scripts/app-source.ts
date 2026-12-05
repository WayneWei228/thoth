import path from 'node:path';

import { appSource } from '../lib/app_build.ts';
import { readBuild } from '../lib/self_update.ts';

const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..'));
console.log(`${appSource(root) || '-'} ${readBuild(root, '').commit || '-'}`);
