# Steam 好友联机测试

使用 Valve 的 Spacewar 试用 App ID `480`，无需兑换 CD Key。各玩家运行同一版本并登录 Steam 桌面客户端。[Steamworks Spacewar 示例](https://partner.steamgames.com/doc/sdk/api/example)

Windows 启动包解压后双击 `Start-Steam.cmd`。使用源码时，在仓库根目录运行 `python setup-duo.py`、`npm ci --prefix steam`，再运行 `npm run steam`。已经安装游戏运行文件的电脑可跳过 Python 命令。

房主在浏览器创建房间。好友也启动游戏，然后在 **Steam 好友列表**右键点击房主，选择「加入游戏」，或接受房主发来的 Steam 邀请。浏览器会自动进入房间。

请保持启动窗口、浏览器和 Steam 运行。对局由房主结算。请等好友入座后再用 AI 补齐空位。
