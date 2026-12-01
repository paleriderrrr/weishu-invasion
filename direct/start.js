import { spawn } from 'node:child_process';
import { startServer } from '../game/server/index.js';
import { lanUrls, shutdownHandler } from '../game/server/http/boot.js';

try {
  const srv = await startServer({ duoHome: true, studio: false, assetIndex: false, trustProxy: false });
  const local = new URL('/duo/', srv.url);
  const network = (srv.host === '::' || srv.host === '0.0.0.0' ? lanUrls(srv.port) : [])
    .map(url => new URL('/duo/', url));
  const room = network[0] || local;
  const stop = shutdownHandler(srv);
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  console.log('本机游戏页面', local.href);
  for (const url of network) console.log('局域网地址', url.href);
  console.log('创建房间后，点击「复制链接」并发给好友。');
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', room.href], {
      stdio: 'ignore', windowsHide: true,
    });
    browser.once('error', () => console.log('请手动打开终端显示的游戏地址。'));
    browser.unref();
  }
} catch (error) {
  console.error(error.code === 'EADDRINUSE'
    ? '游戏端口已被占用。请关闭旧的开服窗口后重试。' : error.message);
  process.exitCode = 1;
}
