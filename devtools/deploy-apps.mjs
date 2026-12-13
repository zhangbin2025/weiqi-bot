#!/usr/bin/env node
/**
 * Build, validate, and publish the Windows and Android release artifacts to R2.
 * Both artifacts are fully built and checked before either object is uploaded.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { writeFile, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUCKET = 'weiqi-app';
const DOWNLOAD_BASE = 'https://bot.weiqi.lol';
const EXPECTED_RELEASE_CERT = (process.env.WEIQI_EXPECTED_RELEASE_CERT_SHA256
  || '470970e5867b09a9d7e78812980b662ec8e939f797d3311497dc0644e710ebea')
  .replaceAll(':', '').toLowerCase();
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function loadEnv(allowedKeys) {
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
      if (!allowedKeys.has(key)) continue;
      let value = trimmed.slice(separator + 1).trim();
      if (value.length >= 2 && value[0] === value.at(-1) && (value[0] === "'" || value[0] === '"')) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}

loadEnv(new Set(['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_ACCOUNT_ID']));

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID || '726a32bfa4c2427b140839fb481875d3';

function run(command, args, cwd, label, capture = false, env = process.env) {
  console.log(`\n▶ ${label}\n`);
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: capture ? 'utf8' : undefined,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (capture && result.stdout) process.stdout.write(result.stdout);
    if (capture && result.stderr) process.stderr.write(result.stderr);
    throw new Error(`${label} failed (exit code: ${result.status ?? 'unknown'})`);
  }
  return capture ? result.stdout : '';
}

function requireFile(path, label) {
  if (!existsSync(path) || !statSync(path).isFile() || statSync(path).size === 0) {
    throw new Error(`${label} is missing or empty: ${path}`);
  }
  const size = statSync(path).size;
  console.log(`✓ ${label}: ${(size / 1024 / 1024).toFixed(1)} MB`);
  return { path, size };
}

function findAndroidSdk() {
  let sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) {
    const localProperties = resolve(ROOT, 'clients/app/android/local.properties');
    if (existsSync(localProperties)) {
      const match = readFileSync(localProperties, 'utf8').match(/^sdk\.dir=(.+)$/m);
      if (match) sdk = match[1].replace(/\\:/g, ':').replace(/\\\\/g, '\\');
    }
  }
  if (!sdk || !existsSync(sdk)) {
    throw new Error('Android SDK not found. Set ANDROID_HOME/ANDROID_SDK_ROOT or configure clients/app/android/local.properties.');
  }
  return resolve(sdk);
}

function findApkSigner(sdk) {
  const buildTools = resolve(sdk, 'build-tools');
  if (!existsSync(buildTools)) throw new Error(`Android build-tools not found: ${buildTools}`);
  const dirs = readdirSync(buildTools).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const version of dirs) {
    const candidate = resolve(buildTools, version, process.platform === 'win32' ? 'apksigner.bat' : 'apksigner');
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`apksigner not found under ${buildTools}`);
}

async function verifyRemoteObject(path, expectedSize, label) {
  const url = `${DOWNLOAD_BASE}${path}`;
  let body;
  try {
    // Node's built-in fetch does not consistently honor HTTP(S)_PROXY.
    // curl does, and rcloneEnvironment() supplies the reachable container proxy.
    body = execFileSync('curl', [
      '--fail',
      '--silent',
      '--show-error',
      '--location',
      '--connect-timeout', '10',
      '--max-time', '30',
      url,
    ], {
      encoding: 'utf8',
      env: rcloneEnvironment(),
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    throw new Error(`${label} verification request failed (GET ${url}): ${detail}`);
  }

  let metadata;
  try {
    metadata = JSON.parse(body);
  } catch {
    throw new Error(`${label} verification failed: GET ${url} returned invalid JSON`);
  }
  if (metadata.size !== expectedSize) {
    throw new Error(`${label} size mismatch in R2: expected ${expectedSize}, got ${metadata.size}`);
  }
  console.log(`✓ ${label} verified in R2: ${metadata.size} bytes`);
}

async function createRcloneConfig() {
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error('Missing R2 S3 credentials. Configure R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY in ~/.config/weiqi-dev/.env (or /run/secrets/cloudflare.env in the dev container).');
  }

  const configPath = resolve('/tmp', `rclone-r2-${process.pid}-${Date.now()}.conf`);
  const config = [
    '[r2]',
    'type = s3',
    'provider = Other',
    `access_key_id = ${accessKeyId}`,
    `secret_access_key = ${secretAccessKey}`,
    `endpoint = https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    'force_path_style = false',
    '',
  ].join('\n');
  await writeFile(configPath, config, { mode: 0o600, flag: 'wx' });
  return configPath;
}

function rcloneEnvironment() {
  // The dev container's loopback is not the host. setup.sh publishes the
  // reachable host-side proxy URL as WEIQI_CONTAINER_PROXY.
  const proxy = process.env.WEIQI_CONTAINER_PROXY
    || process.env.HTTPS_PROXY
    || process.env.https_proxy
    || process.env.HTTP_PROXY
    || process.env.http_proxy;
  if (!proxy) return process.env;
  return {
    ...process.env,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    ALL_PROXY: proxy,
    http_proxy: proxy,
    https_proxy: proxy,
    all_proxy: proxy,
  };
}

function upload(file, key, label, contentType, filename, configPath) {
  run('rclone', [
    'copyto',
    file.path,
    `r2:${BUCKET}/${key}`,
    '--config', configPath,
    '--s3-no-check-bucket',
    '--contimeout', '15s',
    '--timeout', '2m',
    '--retries', '2',
    '--low-level-retries', '3',
    '--header-upload', `Content-Type: ${contentType}`,
    '--header-upload', `Content-Disposition: attachment; filename=\"${filename}\"`,
    '-vv',
    '--progress',
  ], ROOT, `Upload ${label} to Cloudflare R2 (with progress)`, false, rcloneEnvironment());
}

async function main() {
  const target = process.argv[2] || 'all';
  if (!['all', 'win', 'apk', 'check'].includes(target) || process.argv.length > 3) {
    throw new Error('Usage: npm run deploy:apps -- [all|win|apk|check]');
  }
  const checkOnly = target === 'check';
  const deployWindows = checkOnly || target === 'all' || target === 'win';
  const deployAndroid = checkOnly || target === 'all' || target === 'apk';

  const desktopPackage = deployWindows
    ? JSON.parse(readFileSync(resolve(ROOT, 'clients/desktop/package.json'), 'utf8'))
    : null;
  let windows = null;
  let apk = null;

  console.log('Selected release targets:');
  if (deployWindows) console.log(`  Windows: ${desktopPackage.version}`);
  if (deployAndroid) {
    const androidGradle = readFileSync(resolve(ROOT, 'clients/app/android/app/build.gradle'), 'utf8');
    const androidVersion = androidGradle.match(/versionName\s+"([^"]+)"/)?.[1];
    const androidVersionCode = androidGradle.match(/versionCode\s+(\d+)/)?.[1];
    if (!androidVersion || !androidVersionCode) {
      throw new Error('Could not read Android version metadata from its project configuration.');
    }
    console.log(`  Android: ${androidVersion} (versionCode ${androidVersionCode})`);
  }
  console.log(`  R2 bucket: ${BUCKET}`);

  // Build sequentially to avoid competing for memory and disk.
  if (deployWindows) {
    if (!desktopPackage.version) throw new Error('Could not read Windows version metadata.');
    run(npm, ['run', 'dist:desktop'], ROOT, 'Build Windows x64 ZIP');
    const windowsName = `WeiqiBot-${desktopPackage.version}-win.zip`;
    const windowsPath = resolve(ROOT, 'clients/desktop/dist-builder', windowsName);
    windows = requireFile(windowsPath, 'Windows release ZIP');
    run('unzip', ['-tq', windows.path], ROOT, 'Validate Windows ZIP archive');
  }

  let signer = null;
  let env = process.env;
  if (deployAndroid) {
    const sdk = findAndroidSdk();
    signer = findApkSigner(sdk);
    env = { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk };
    run(resolve(ROOT, 'clients/app/android/gradlew'), ['assembleRelease'], resolve(ROOT, 'clients/app/android'), 'Build signed Android release APK', false, env);

    const apkPath = resolve(ROOT, 'clients/app/android/app/build/outputs/apk/release/app-release.apk');
    apk = requireFile(apkPath, 'Android release APK');
    const signerOutput = run(signer, ['verify', '--print-certs', apk.path], ROOT, 'Verify Android APK signature', true, env);
    const fingerprint = signerOutput.match(/Signer #1 certificate SHA-256 digest:\s*([0-9a-fA-F:]+)/)?.[1]
      ?.replaceAll(':', '').toLowerCase();
    if (!fingerprint) throw new Error('Could not read the Android APK signing certificate SHA-256 fingerprint.');
    if (fingerprint !== EXPECTED_RELEASE_CERT) {
      throw new Error(`Unexpected Android release signing certificate: ${fingerprint}; expected ${EXPECTED_RELEASE_CERT}. Override WEIQI_EXPECTED_RELEASE_CERT_SHA256 only when intentionally rotating the release key.`);
    }
    console.log(`✓ Android release signature verified (SHA-256 ${fingerprint})`);
  }

  // Check uploader and credentials only after all selected artifacts have built and passed validation.
  if (windows || apk) {
    try {
      execFileSync('rclone', ['version'], { stdio: 'ignore' });
    } catch {
      throw new Error('rclone is not installed or is not available in PATH.');
    }
  }

  let rcloneConfig = null;
  try {
    if (windows || apk) rcloneConfig = await createRcloneConfig();
    if (checkOnly) {
      // Validate actual R2 write access without touching production release keys.
      const probePath = resolve('/tmp', `weiqi-r2-check-${process.pid}.txt`);
      const probeKey = `healthchecks/weiqi-dev-${process.pid}.txt`;
      await writeFile(probePath, 'weiqi-dev R2 connectivity check\\n', { mode: 0o600 });
      try {
        execFileSync('rclone', [
          'copyto', probePath, `r2:${BUCKET}/${probeKey}`,
          '--config', rcloneConfig, '--s3-no-check-bucket',
        ], { stdio: 'inherit', env: rcloneEnvironment() });
        console.log('✓ R2 upload access verified');
      } finally {
        try {
          execFileSync('rclone', [
            'deletefile', `r2:${BUCKET}/${probeKey}`, '--config', rcloneConfig,
          ], { stdio: 'ignore', env: rcloneEnvironment() });
        } catch {
          console.warn(`R2 health-check object could not be removed: ${probeKey}`);
        }
        try { await unlink(probePath); } catch {}
      }
      console.log('✓ R2 connectivity check completed; no release artifacts were uploaded.');
      return;
    }
    if (windows) upload(windows, 'WeiqiBot-win.zip', 'Windows ZIP', 'application/zip', 'WeiqiBot-win.zip', rcloneConfig);
    if (apk) upload(apk, 'weiqi-app.apk', 'Android APK', 'application/vnd.android.package-archive', 'weiqi-app.apk', rcloneConfig);
  } finally {
    if (rcloneConfig) {
      try { await unlink(rcloneConfig); } catch {}
    }
  }

  if (windows) await verifyRemoteObject('/api/win/info', windows.size, 'Windows package');
  if (apk) await verifyRemoteObject('/api/apk/info', apk.size, 'Android package');

  console.log('\n✓ Selected release artifacts uploaded and verified.');
  if (windows) console.log(`  Windows: ${DOWNLOAD_BASE}/win`);
  if (apk) console.log(`  Android: ${DOWNLOAD_BASE}/apk`);
}

main().catch(error => {
  console.error(`\n✗ App deployment aborted: ${error.message}`);
  process.exitCode = 1;
});
