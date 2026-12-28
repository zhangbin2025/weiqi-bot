#!/usr/bin/env node
/** Keep the explainer asset directory model-free; mini-apps download models online. */
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = join(ROOT, 'clients/web/public');
const LEGACY_DIR = join(PUBLIC_DIR, 'weiqi-explainer');
const EXPLAINER_DIR = join(PUBLIC_DIR, 'explainer');

if (existsSync(LEGACY_DIR)) rmSync(LEGACY_DIR, { recursive: true, force: true });
mkdirSync(EXPLAINER_DIR, { recursive: true });
for (const entry of readdirSync(EXPLAINER_DIR)) {
  if (entry !== '.gitkeep') rmSync(join(EXPLAINER_DIR, entry), { recursive: true, force: true });
}
console.log('Explainer assets prepared without bundled models; mini-apps download selected models online.');
