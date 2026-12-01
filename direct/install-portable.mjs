import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const client = path.join(root, 'client');
const entry = path.join(client, 'app', 'direct', 'start.js');

function extract(archive, destination) {
  const unpack = spawnSync('tar.exe', ['-xf', archive, '-C', destination], { stdio: 'inherit', windowsHide: true });
  if (unpack.status !== 0) throw new Error(unpack.error?.message ?? '无法解压 ' + path.basename(archive));
}

try {
  if (!existsSync(entry)) {
    console.log('首次启动正在解压本地游戏资源。');
    const stage = mkdtempSync(path.join(root, 'install-'));
    try {
      extract(path.join(root, 'base.tar.gz'), stage);
      const app = path.join(stage, 'app');
      const assets = path.join(root, 'assets');
      for (const folder of ['game', 'game_ops']) mkdirSync(path.join(app, folder, 'public', 'assets'), { recursive: true });
      for (const archive of readdirSync(assets).filter(name => name.endsWith('.tar.gz')).sort()) {
        console.log('正在解压 ' + archive);
        extract(path.join(assets, archive), app);
      }
      if (!existsSync(path.join(app, 'direct', 'start.js'))) throw new Error('游戏启动文件缺失');
      try { renameSync(stage, client); }
      catch (error) { if (!existsSync(entry)) throw error; }
    } finally { if (existsSync(stage)) rmSync(stage, { recursive: true, force: true, maxRetries: 3 }); }
  }
  const flags = process.argv.includes('--local') ? ['--local'] : [];
  if (!process.argv.includes('--no-open')) flags.push('--open');
  const result = spawnSync(process.execPath, [entry, ...flags], { cwd: path.join(client, 'app'), stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
