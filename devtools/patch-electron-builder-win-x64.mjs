import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const target = resolve(process.cwd(), 'node_modules/app-builder-lib/out/winPackager.js');
let source = readFileSync(target, 'utf8');

if (!source.includes('rcedit-ia32.exe') || !source.includes('rcedit-x64.exe')) {
  if (source.includes('rcedit-x64.exe')) {
    console.log('✓ Electron Builder already uses the x64 rcedit helper.');
    process.exit(0);
  }
  throw new Error(`Could not find Electron Builder rcedit helpers in ${target}`);
}

const ia32Index = source.indexOf('rcedit-ia32.exe');
const callIndex = source.lastIndexOf('execWine', ia32Index);
if (callIndex < 0) throw new Error('Could not locate the execWine call for rcedit.');

const open = source.indexOf('(', callIndex + 'execWine'.length);
if (open < 0) throw new Error('Could not parse the execWine call.');

let depth = 0;
let quote = null;
let escaped = false;
let close = -1;
for (let i = open; i < source.length; i++) {
  const ch = source[i];
  if (quote) {
    if (escaped) escaped = false;
    else if (ch === '\\\\') escaped = true;
    else if (ch === quote) quote = null;
    continue;
  }
  if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
  if (ch === '(') depth++;
  else if (ch === ')' && --depth === 0) { close = i; break; }
}
if (close < 0) throw new Error('Could not find the end of the execWine call.');

const argsText = source.slice(open + 1, close);
const args = [];
let start = 0;
let parens = 0;
let brackets = 0;
let braces = 0;
quote = null;
escaped = false;
for (let i = 0; i < argsText.length; i++) {
  const ch = argsText[i];
  if (quote) {
    if (escaped) escaped = false;
    else if (ch === '\\\\') escaped = true;
    else if (ch === quote) quote = null;
    continue;
  }
  if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
  if (ch === '(') parens++;
  else if (ch === ')') parens--;
  else if (ch === '[') brackets++;
  else if (ch === ']') brackets--;
  else if (ch === '{') braces++;
  else if (ch === '}') braces--;
  else if (ch === ',' && parens === 0 && brackets === 0 && braces === 0) {
    args.push(argsText.slice(start, i).trim());
    start = i + 1;
  }
}
args.push(argsText.slice(start).trim());

if (args.length === 3 && args[0].includes('rcedit-x64.exe') && args[1] === 'null') {
  console.log('✓ Electron Builder is already patched for Windows x64-only builds.');
  process.exit(0);
}
if (args.length !== 3 || !args[0].includes('rcedit-ia32.exe') || !args[1].includes('rcedit-x64.exe')) {
  throw new Error('Unexpected Electron Builder execWine(rcedit) call shape; refusing to modify it.');
}

const replacement = `${args[1]}, null, ${args[2]}`;
source = source.slice(0, open + 1) + replacement + source.slice(close);
writeFileSync(target, source);
console.log('✓ Electron Builder patched: Windows resource editing now uses rcedit-x64.exe only.');
