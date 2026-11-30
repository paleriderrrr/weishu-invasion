import { spawn } from 'node:child_process';
import { reportSteamError, runSteam } from './launcher.js';

function openBrowser(url) {
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command', "Start-Process '" + url.href + "'",
  ], { stdio: 'ignore', windowsHide: true });
  child.once('error', () => console.log('请在浏览器手动打开上面的本机链接。'));
  child.unref();
}

try {
  await runSteam(process.argv.slice(2), openBrowser);
} catch (error) {
  reportSteamError(error);
}
