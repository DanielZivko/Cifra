#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function parseSemver(ver) {
  const m = String(ver).trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) {
    throw new Error(`Versão semver inválida: "${ver}". Use o formato X.Y.Z (ex: 1.0.1).`);
  }
  return {
    major: parseInt(m[1], 10),
    minor: parseInt(m[2], 10),
    patch: parseInt(m[3], 10),
  };
}

function toBuildCode({ major, minor, patch }) {
  return major * 10000 + minor * 100 + patch;
}

const arg = (process.argv[2] ?? 'patch').trim();
const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const current = parseSemver(pkg.version ?? '1.0.0');

let next;
if (arg === 'major') {
  next = { major: current.major + 1, minor: 0, patch: 0 };
} else if (arg === 'minor') {
  next = { major: current.major, minor: current.minor + 1, patch: 0 };
} else if (arg === 'patch') {
  next = { major: current.major, minor: current.minor, patch: current.patch + 1 };
} else {
  next = parseSemver(arg);
}

const nextStr = `${next.major}.${next.minor}.${next.patch}`;
const buildCode = toBuildCode(next);

// 1. package.json
pkg.version = nextStr;
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');

// 2. package-lock.json (root version fields)
const lockPath = path.join(ROOT, 'package-lock.json');
if (fs.existsSync(lockPath)) {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  lock.version = nextStr;
  if (lock.packages?.['']) {
    lock.packages[''].version = nextStr;
  }
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
}

// 3. src-tauri/tauri.conf.json
const tauriConfPath = path.join(ROOT, 'src-tauri', 'tauri.conf.json');
if (fs.existsSync(tauriConfPath)) {
  const conf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  conf.version = nextStr;
  fs.writeFileSync(tauriConfPath, `${JSON.stringify(conf, null, 2)}\n`, 'utf8');
}

// 4. src-tauri/Cargo.toml
const cargoPath = path.join(ROOT, 'src-tauri', 'Cargo.toml');
if (fs.existsSync(cargoPath)) {
  const cargo = fs.readFileSync(cargoPath, 'utf8');
  const updatedCargo = cargo.replace(/^version\s*=\s*"[^"]+"/m, `version = "${nextStr}"`);
  fs.writeFileSync(cargoPath, updatedCargo, 'utf8');
}

// 5. android/app/build.gradle
const gradlePath = path.join(ROOT, 'android', 'app', 'build.gradle');
if (fs.existsSync(gradlePath)) {
  let gradle = fs.readFileSync(gradlePath, 'utf8');
  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${buildCode}`);
  gradle = gradle.replace(/versionName\s+"[^"]+"/, `versionName "${nextStr}"`);
  fs.writeFileSync(gradlePath, gradle, 'utf8');
}

// 6. ios/App/App.xcodeproj/project.pbxproj
const pbxPath = path.join(ROOT, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
if (fs.existsSync(pbxPath)) {
  let pbx = fs.readFileSync(pbxPath, 'utf8');
  pbx = pbx.replace(/MARKETING_VERSION\s*=\s*[^;]+;/g, `MARKETING_VERSION = ${nextStr};`);
  pbx = pbx.replace(/CURRENT_PROJECT_VERSION\s*=\s*[^;]+;/g, `CURRENT_PROJECT_VERSION = ${buildCode};`);
  fs.writeFileSync(pbxPath, pbx, 'utf8');
}

console.log(`Cifra atualizado para v${nextStr} (buildCode ${buildCode}) em package.json, Tauri, Android e iOS!`);
