#!/usr/bin/env node
/**
 * Build the web app, validate its version metadata, sync it to Worker assets,
 * and deploy only after every local check succeeds.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const WORKER_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(WORKER_DIR, '../../..');
const DIST_DIR = resolve(ROOT, 'dist-web');
const PUBLIC_DIR = resolve(WORKER_DIR, 'public');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function loadEnv() {
  const envPaths = [
    process.env.WEIQI_CLOUDFLARE_ENV_FILE,
    '/run/secrets/cloudflare.env',
    process.env.HOME ? resolve(process.env.HOME, '.config/weiqi-dev/.env') : null,
    resolve(ROOT, '.env'),
  ].filter(Boolean);

  for (const envPath of envPaths) {
    if (!existsSync(envPath)) continue;
    const content = readFileSync(envPath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      let trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('export ')) trimmed = trimmed.slice(7).trim();
      const separator = trimmed.indexOf('=');
      if (separator <= 0) continue;
      const key = trimmed.slice(0, separator).trim();
      if (!['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'].includes(key)) continue;
      let value = trimmed.slice(separator + 1).trim();
      if (value.length >= 2 && value[0] === value.at(-1) && (value[0] === "'" || value[0] === '"')) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}

loadEnv();

function run(command, args, cwd, label) {
  console.log(`\n▶ ${label}\n`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: process.env,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${label} failed (exit code: ${result.status ?? 'unknown'})`);
  }
}

function listFiles(dir, base = dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const path = resolve(dir, name);
    const relative = path.slice(base.length + 1).replaceAll('\\', '/');
    const stat = statSync(path);
    if (stat.isDirectory()) {
      files.push(...listFiles(path, base));
    } else if (stat.isFile()) {
      files.push({ path: relative, size: stat.size });
    }
  }
  return files;
}

function readAndValidateBuild() {
  const indexPath = resolve(DIST_DIR, 'index.html');
  const versionPath = resolve(DIST_DIR, 'version.json');

  if (!existsSync(indexPath) || statSync(indexPath).size === 0) {
    throw new Error('Build output is missing or empty: dist-web/index.html');
  }
  if (!existsSync(versionPath) || statSync(versionPath).size === 0) {
    throw new Error('Build output is missing or empty: dist-web/version.json');
  }

  let metadata;
  try {
    metadata = JSON.parse(readFileSync(versionPath, 'utf8'));
  } catch (error) {
    throw new Error(`dist-web/version.json is not valid JSON: ${error.message}`);
  }

  const version = metadata?.version;
  if (typeof version !== 'string' || !/^\d{12}$/.test(version)) {
    throw new Error('dist-web/version.json must contain a 12-digit YYYYMMDDHHMM version');
  }

  const files = listFiles(DIST_DIR);
  if (files.length === 0) {
    throw new Error('Build output contains no files');
  }

  // The root index.html is only a redirect page. Validate cache-busting on
  // actual application pages (for example assistant/index.html) instead.
  const htmlFiles = files.filter(file => file.path.endsWith('.html'));
  let assetReferences = 0;
  let versionedReferences = 0;

  for (const file of htmlFiles) {
    const html = readFileSync(resolve(DIST_DIR, file.path), 'utf8');
    const references = html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))(\?[^"]*)?"/g);

    for (const match of references) {
      const assetPath = match[1];
      if (/^(?:https?:)?\/\//i.test(assetPath)) {
        continue;
      }

      assetReferences++;
      if (match[2]?.includes(`v=${version}`)) {
        versionedReferences++;
      } else {
        throw new Error(`HTML asset reference is missing version ${version}: dist-web/${file.path} -> ${assetPath}`);
      }
    }
  }

  if (assetReferences === 0) {
    throw new Error('No local JS/CSS asset references found in generated HTML; cannot verify cache-busting');
  }

  console.log(`✓ Cache-busted HTML asset references: ${versionedReferences}`);
  console.log(`✓ Build version: ${version}`);
  console.log(`✓ Build output: ${files.length} files`);
  return { version, files };
}

function syncBuild(files, version) {
  console.log('\n▶ Sync dist-web to Cloudflare Worker public/\n');

  // public/ is the generated Worker asset directory. Remove previous build
  // output but preserve the tracked .gitkeep placeholder.
  mkdirSync(PUBLIC_DIR, { recursive: true });
  for (const name of readdirSync(PUBLIC_DIR)) {
    if (name === '.gitkeep') continue;
    rmSync(resolve(PUBLIC_DIR, name), { recursive: true, force: true });
  }
  cpSync(DIST_DIR, PUBLIC_DIR, { recursive: true });

  const syncedVersionPath = resolve(PUBLIC_DIR, 'version.json');
  if (!existsSync(syncedVersionPath)) {
    throw new Error('Synced public/version.json is missing');
  }
  const syncedMetadata = JSON.parse(readFileSync(syncedVersionPath, 'utf8'));
  if (syncedMetadata?.version !== version) {
    throw new Error('Synced version.json does not match dist-web/version.json');
  }

  // .gitkeep is a tracked repository placeholder, not a deployed build asset.
  const syncedFiles = listFiles(PUBLIC_DIR).filter(file => file.path !== '.gitkeep');
  if (syncedFiles.length !== files.length) {
    throw new Error(`File count mismatch after sync: source=${files.length}, public=${syncedFiles.length}`);
  }

  for (const file of files) {
    const destination = resolve(PUBLIC_DIR, file.path);
    if (!existsSync(destination) || !statSync(destination).isFile()) {
      throw new Error(`Synced file is missing: public/${file.path}`);
    }
    if (statSync(destination).size !== file.size) {
      throw new Error(`Synced file size mismatch: public/${file.path}`);
    }
  }

  console.log(`✓ Synced ${syncedFiles.length} files`);
  console.log(`✓ Worker asset version: ${version}`);
}

const checkOnly = process.argv[2] === '--check';
if (process.argv.length > 3 || (process.argv[2] && !checkOnly)) {
  console.error('Usage: node deploy.mjs [--check]');
  process.exit(2);
}

try {
  run(npm, ['run', 'build:web'], ROOT, 'Build web application');
  const build = readAndValidateBuild();
  syncBuild(build.files, build.version);
  run(npx, ['--yes', 'wrangler@4.170.0', 'deploy', ...(checkOnly ? ['--dry-run'] : [])], WORKER_DIR, checkOnly ? 'Validate Cloudflare Worker deployment bundle' : 'Deploy Cloudflare Worker');
  console.log(checkOnly
    ? `\n✓ Deployment dry-run completed (version ${build.version}); nothing was published.`
    : `\n✓ Deployment completed (version ${build.version})`);
} catch (error) {
  console.error(`\n✗ Deployment aborted: ${error.message}`);
  process.exitCode = 1;
}
