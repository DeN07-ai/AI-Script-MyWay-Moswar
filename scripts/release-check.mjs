#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
export const MAIN_SCRIPT = 'AI MyWay.user.js';

function readHeader(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const start = content.indexOf('// ==UserScript==');
  const end = content.indexOf('// ==/UserScript==');
  if (start < 0 || end < 0) throw new Error('Отсутствует заголовок userscript');
  return { content, header: content.slice(start, end + '// ==/UserScript=='.length) };
}

function directive(header, name) {
  const lines = header.split(/\r?\n/);
  const values = lines
    .map(line => /^\/\/\s*@([a-zA-Z0-9_-]+)\s+(.*)$/.exec(line))
    .filter(match => match && match[1] === name)
    .map(match => match[2].trim());
  if (values.length !== 1) throw new Error(`Должна быть одна директива @${name}`);
  return values[0];
}

export function runCheck(root = projectRoot) {
  const filePath = path.join(root, MAIN_SCRIPT);
  if (!fs.existsSync(filePath)) throw new Error(`Не найден source-файл: ${MAIN_SCRIPT}`);
  const { content, header } = readHeader(filePath);
  const name = directive(header, 'name');
  const version = directive(header, 'version');
  const namespace = directive(header, 'namespace');
  const updateURL = directive(header, 'updateURL');
  const downloadURL = directive(header, 'downloadURL');
  if (name !== 'AI MyWay') throw new Error(`Некорректный @name: ${name}`);
  if (namespace !== 'MyWay.Moswar') throw new Error(`Некорректный @namespace: ${namespace}`);
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) throw new Error(`Некорректный @version: ${version}`);
  const encodedName = 'AI%20MyWay.user.js';
  const expected = `https://raw.githubusercontent.com/DeN07-ai/AI-Script-MyWay-Moswar/refs/heads/main/${encodedName}`;
  if (updateURL !== expected || downloadURL !== expected) {
    throw new Error('updateURL/downloadURL должны указывать только на AI MyWay.user.js');
  }
  if (!content.includes('// @grant')) throw new Error('Заголовок userscript не содержит grants');
  return { version, name, namespace, file: MAIN_SCRIPT };
}

function bumpVersion(version) {
  const parts = version.split('.').map(Number);
  if (parts.some(value => !Number.isInteger(value))) throw new Error('Некорректная версия');
  parts[parts.length - 1]++;
  return parts.join('.');
}

export function bumpRelease(root = projectRoot) {
  const filePath = path.join(root, MAIN_SCRIPT);
  const { content, header } = readHeader(filePath);
  const current = directive(header, 'version');
  const next = bumpVersion(current);
  const updated = content.replace(/^\/\/\s*@version(?:\s+.*)?$/m, `// @version      ${next}`);
  fs.writeFileSync(filePath, updated, 'utf8');
  return { current, next, file: MAIN_SCRIPT };
}

const args = process.argv.slice(2);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    if (args.includes('--bump')) {
      const result = bumpRelease();
      console.log(`Версия повышена: ${result.current} -> ${result.next}`);
    } else {
      const result = runCheck();
      console.log(`Проверка пройдена: ${result.name} ${result.version}`);
      console.log(`Source: ${result.file}`);
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
