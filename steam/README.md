# Steam 好友联机测试

使用 Valve 的 Spacewar 测试 App ID `480`。各玩家需要同一份项目版本、Node.js 22 或更新版本，以及已登录的 Steam 桌面客户端。Spacewar 测试直接初始化 App ID，无需 CD Key。[Steamworks Spacewar 示例](https://partner.steamgames.com/doc/sdk/api/example)

在仓库根目录安装项目运行文件和 Steam 联机组件。已经执行过项目安装的电脑只需运行第二条命令。

```powershell
python setup-duo.py
npm ci --prefix steam
```

房主运行 `npm run steam -- host`，打开终端显示的本机页面并创建对抗房间。终端随后显示 Steam 大厅 ID，发给要加入的 Steam 好友。

好友运行 `npm run steam -- join <Steam大厅ID>`，打开终端显示的本机链接。页面会用大厅里的六位房间码自动加入。Steam 大厅 ID 用于启动联机，六位房间码是游戏内的房间标识。

每位玩家的浏览器从自己的电脑读取游戏文件。对局请求经 Steam Networking Messages 发给房主，由房主的游戏服务结算。这个模式只监听本机地址，可直接退出 Cloudflare 隧道。房主退出联机进程后对局结束。退出时可在终端按 Ctrl+C。
