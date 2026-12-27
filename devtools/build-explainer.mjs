#!/usr/bin/env node
/** Copy a qualified model or an explicitly allowed experimental candidate into local web assets. */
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

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

if (!existsSync(join(SOURCE_DIR, 'manifest.json'))) {
  console.error(`Missing model manifest: ${join(SOURCE_DIR, 'manifest.json')}\nTrain, evaluate and explicitly promote a model before building the app.`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(join(SOURCE_DIR, 'manifest.json'), 'utf8'));
const allowCandidate = process.env.WEIQI_EXPLAINER_ALLOW_CANDIDATE === '1';
const allowedStatus = manifest.promotionStatus === 'qualified'
  || (allowCandidate && manifest.promotionStatus === 'candidate');
const modelRoles = manifest.schemaVersion === '1.0.0'
  ? new Set(['encoder', 'decoder'])
  : ['2.0.0', '3.0.0'].includes(manifest.schemaVersion)
    ? new Set(['model'])
    : null;
const requiredRoles = modelRoles ? new Set(modelRoles) : null;
if (!requiredRoles || !allowedStatus
  || !/^[a-fA-F0-9]{64}$/.test(manifest.checkpointSha256 || '')) {
  throw new Error('A qualified model is required unless WEIQI_EXPLAINER_ALLOW_CANDIDATE=1 explicitly enables a candidate with a checkpoint hash');
}
if (!Array.isArray(manifest.modelFiles)) throw new Error('Model manifest has no modelFiles list');
for (const file of manifest.modelFiles) {
  if (!requiredRoles.has(file.role)) continue;
  if (basename(file.file) !== file.file) throw new Error(`Invalid model filename: ${file.file}`);
  const source = join(SOURCE_DIR, file.file);
  if (!existsSync(source)) throw new Error(`Missing ${file.role} model file: ${source}`);
  const assetBytes = readFileSync(source);
  const modelBytes = file.file.endsWith('.b64')
    ? Buffer.from(assetBytes.toString('utf8').trim(), 'base64')
    : assetBytes;
  if (modelBytes.byteLength !== file.sizeBytes || sha256(modelBytes) !== file.sha256) {
    throw new Error(`Model integrity check failed: ${file.file}`);
  }
  requiredRoles.delete(file.role);
}
if (requiredRoles.size) throw new Error(`Missing model roles: ${[...requiredRoles].join(', ')}`);

mkdirSync(OUT_DIR, { recursive: true });
for (const file of manifest.modelFiles) {
  if (modelRoles.has(file.role)) {
    copyFileSync(join(SOURCE_DIR, file.file), join(OUT_DIR, file.file));
  }
}
writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`${manifest.promotionStatus === 'qualified' ? 'Qualified' : 'EXPERIMENTAL candidate'} explainer ${manifest.modelId}@${manifest.version} copied to clients/web/public/weiqi-explainer/`);
