#!/usr/bin/env node
/** Copy a qualified weiqi-evolution ONNX model into the local web app assets. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SOURCE_DIR = resolve(
  process.env.WEIQI_EXPLAINER_EXPORT_DIR
    || join(ROOT, '..', 'weiqi-evolution', 'artifacts', 'exports', 'current'),
);
const OUT_DIR = join(ROOT, 'clients/web/public/weiqi-explainer');

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

if (!existsSync(join(SOURCE_DIR, 'manifest.json'))) {
  console.error(`Missing model manifest: ${join(SOURCE_DIR, 'manifest.json')}\nTrain, evaluate and explicitly promote a model before building the app.`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(join(SOURCE_DIR, 'manifest.json'), 'utf8'));
if (manifest.schemaVersion !== '1.0.0' || manifest.promotionStatus !== 'qualified') {
  throw new Error('Only a schema 1.0.0 model with promotionStatus=qualified can be packaged');
}
if (!Array.isArray(manifest.modelFiles)) throw new Error('Model manifest has no modelFiles list');

const requiredRoles = new Set(['encoder', 'decoder']);
for (const file of manifest.modelFiles) {
  if (!requiredRoles.has(file.role)) continue;
  if (basename(file.file) !== file.file) throw new Error(`Invalid model filename: ${file.file}`);
  const source = join(SOURCE_DIR, file.file);
  if (!existsSync(source)) throw new Error(`Missing ${file.role} model file: ${source}`);
  const size = readFileSync(source).byteLength;
  if (size !== file.sizeBytes || sha256(source) !== file.sha256) {
    throw new Error(`Model integrity check failed: ${file.file}`);
  }
  requiredRoles.delete(file.role);
}
if (requiredRoles.size) throw new Error(`Missing model roles: ${[...requiredRoles].join(', ')}`);

mkdirSync(OUT_DIR, { recursive: true });
for (const file of manifest.modelFiles) {
  if (file.role === 'encoder' || file.role === 'decoder') {
    copyFileSync(join(SOURCE_DIR, file.file), join(OUT_DIR, file.file));
  }
}
writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Qualified explainer ${manifest.modelId}@${manifest.version} copied to clients/web/public/weiqi-explainer/`);
