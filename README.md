# 卫戍协议：侵略 · Stronghold Protocol: Invasion

## 四人 2V2 协防分支

每位玩家同时部署干员和怪物，可在原版怪物棋盘上按距门远近安排各组出场。房间支持 1V1、2V2 和四人混战，房主可以用 AI 补满空位。2V2 先守自己的对位，实际漏进蓝门的怪物交给队友协防。

### 联机启动

下载 [Windows x64 完整包](https://github.com/paleriderrrr/weishu-invasion/releases/latest)，解压后双击 `Start-Game.cmd`。首次启动会解包素材。可用的线上房间与启动包版本一致时，房间由上海服务器同步。其余情况自动使用本机和局域网。指定本机模式可运行 `Start-Game.cmd --local`。

公网联机的玩家各自启动自己的包，再打开邀请链接或在本机大厅粘贴房间码。游戏页面和素材随包提供。

从源码启动需要 Node.js 22 或更高版本和 Python 3.11 或更高版本。在仓库根目录执行：

```sh
python setup-duo.py
npm run duo
```

打开终端显示的对抗大厅地址创建房间。已有上游 v1.2.0 本体包时，可以运行 `python setup-duo.py "4v4-windows-v1.2.0.zip"` 安装，脚本会校验 SHA-256。若从源码运行并需要原版模型和场景，请将配套素材按目录合并，保留两侧的 `public/assets/` 和 `data/local-assets.json`。

[2V2 规则](game/docs/DUO.md) · [逐轮原版出怪表](game/docs/DUO-WAVES.md) · [侵略版 v1.2.0 发行包](https://github.com/lanxi-whale/weishu-invasion/releases/tag/v1.2.0)

[联机与本地开服说明](direct/README.md)


> ▶ **试玩视频（4v4 v1.0.0 联机测试）**：<https://www.bilibili.com/video/BV1zT1tz3Enr>

> 本项目以 B 站 UP 主 **Ausevay** 的作品《卫戍协议：盟约》为基础二次创作。
>
> - 原视频：<https://www.bilibili.com/video/BV1QoaU6gEF2>
> - 原作者仓库：<https://github.com/sganggs/Stronghold-Protocol>
>
> 「盟约」的代码、玩法设计与美术资产版权归原作者 Ausevay 所有；本仓库只做**非官方同人延伸**，不是原作，也不代表原作者立场。请先看上面的原视频和原仓库。

《明日方舟》季节性自走棋塔防玩法「卫戍协议」的**非官方同人二次创作**。

本仓库包含两部分：

- `game/` —— **Ausevay《卫戍协议：盟约》的浏览器端实现**（单人或 1–4 人联机合作），GPL-3.0，来自原作者仓库的版本。
- 仓库根目录 —— 我们在它基础上做的「**侵略**」改造：敌方阵营、怪物图鉴生成、入侵玩法相关的构建脚本，以及解码出来的官方数据表。

> [!IMPORTANT]
> 本项目是玩家自制的**非官方同人作品**，与上海鹰角网络科技有限公司（Hypergryph）、Yostar 及其关联方没有任何关系，未获其授权或认可。

## 上游 4V4 下载

| 版本 | 文件 | 说明 |
|---|---|---|
| **v1.2.0** | [4v4-all-in-one-v1.2.0.zip.part0](../../releases/download/v1.2.0/4v4-all-in-one-v1.2.0.zip.part0) + [part1](../../releases/download/v1.2.0/4v4-all-in-one-v1.2.0.zip.part1) | **整合包（分卷）**：本体+素材+运行环境。合并：`copy /b part0 + part1 all.zip` |
| v1.2.0 | [4v4-windows-v1.2.0.zip](../../releases/download/v1.2.0/4v4-windows-v1.2.0.zip) | 本体（100 MB），素材另下 |
| v1.2.0 | [4v4-assets-v1.2.0.zip](../../releases/download/v1.2.0/4v4-assets-v1.2.0.zip) | 素材（1.9 GB），解压到和本体**同一个上级目录** |
| v1.2.0 | [readme-v1.2.0.txt](../../releases/download/v1.2.0/readme-v1.2.0.txt) | v1.2.0 更新日志 |
| v1.1.0 | [4v4-windows-v1.1.0.zip](../../releases/download/v1.1.0/4v4-windows-v1.1.0.zip) | **问题修复版**（100 MB），解压到新文件夹后双击 `启动游戏.bat` |
| v1.1.0 | [readme-v1.1.0.txt](../../releases/download/v1.1.0/readme-v1.1.0.txt) | 更新说明原文 |
| v1.0.0 | [4v4-windows-v1.0.zip](../../releases/download/v1.0.0/4v4-windows-v1.0.zip) | 首个可玩版本 |
| 素材（选装） | [4v4-assets-v1.0.zip](../../releases/download/v1.0.0/4v4-assets-v1.0.zip) | 2.0 GB 美术与音频，解压到和本体**同一个上级目录**即可合并 |

全部版本见 [Releases](../../releases)。不解压素材也能玩，只是用简化战场和占位图。

## 目录

| 路径 | 内容 |
|---|---|
| `game/` | 游戏本体（来自 Ausevay 的《卫戍协议：盟约》：前端 `public/`、服务端 `server/`、工具 `tools/`、测试 `test/`、文档 `docs/`） |
| `data/` | 玩法数据 |
| `bridge/` | 与客户端桥接的工具 |
| `怪物图鉴/`、`怪物总表/` | 「侵略」用的怪物阵营资料 |
| `gen_monster_faction.py`、`gen_game_monsters.py`、`gen_bestiary_data.py` | 生成怪物/图鉴数据 |
| `invasion-*.css`、`invasion_emblems.py`、`build-invasion-*.py` | 侵略玩法的界面与图标构建 |
| `draw-kazdel-court.py`、`build-kazdel-wireframe.py` | 场景绘制脚本 |
| `decode-client-tables.py`、`import-official-data.mjs` | 官方数据表解码与导入 |
| `官方地图.md`、`官方数据接入.md`、`设计稿.md`、`飞行寻路.md` | 设计与接入说明 |

## 运行

游戏本体需要 Node 22 或 24：

```bash
cd game
npm install
npm run dev
```

具体端口、联机与部署方式见 `game/README.md` 与 `game/Dockerfile`。

## 素材

美术与音频素材（约 1.5 GB）**不在本仓库**，单独发在 Release **`v1.0.0`**：

- **下载**：<https://github.com/lanxi-whale/weishu-invasion/releases/download/v1.0.0/4v4-assets-v1.0.zip>（`4v4-assets-v1.0.zip`，2.0 GB）
- **解压**：解压到**和游戏本体同一个上级目录**——两个包里都有 `4v4-Portable`，会合并。例：本体解到 `D:\Games\4v4-Portable`，素材包也选 `D:\Games`；重新双击 `启动游戏.bat` 就会加载素材。
- 不解压也能玩，只是用简化战场和占位图；想同时留「带素材」和「简化」两份，就分别解到两个目录。

素材版权归 **Ausevay**（<https://github.com/sganggs/Stronghold-Protocol>）与原作方所有，仅供同人交流使用。

## 授权

- **原作**《卫戍协议：盟约》的代码与素材版权归 **Ausevay**（<https://github.com/sganggs/Stronghold-Protocol>），沿用 **GPL-3.0-or-later**（见 `game/LICENSE`）。
- 本仓库新增的「侵略」相关脚本与数据同样以 **GPL-3.0-or-later** 发布。
- 第三方库与素材的授权见 `game/THIRD-PARTY-NOTICES.md` 与 `game/NOTICE.md`。
- 同人作品，仅供学习与玩家交流，不做商业用途；如需使用原作素材，请遵守原作者仓库的授权与说明。
