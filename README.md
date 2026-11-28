<div align="center">
  <h1>CraftDock</h1>
  <p><strong>Minecraft 服务器管理器，专为 Windows Server Core 设计：下载、启动、备份、内网穿透，一个终端界面搞定。</strong></p>
  <p>
    <a href="https://github.com/Server-Core-Mananger/craftdock/stargazers"><img src="https://img.shields.io/github/stars/Server-Core-Mananger/craftdock?style=flat-square&color=e3b341" alt="stars"></a>
    <a href="https://github.com/Server-Core-Mananger/craftdock/blob/main/src/LICENSE"><img src="https://img.shields.io/github/license/Server-Core-Mananger/craftdock?style=flat-square" alt="license"></a>
    <img src="https://img.shields.io/badge/runtime-Node.js-339933?style=flat-square" alt="nodejs">
    <img src="https://img.shields.io/badge/platform-Windows%20Server%20Core-0078d4?style=flat-square" alt="platform">
  </p>
</div>

## 是什么

在 Server Core 上开 Minecraft 服务器，通常要手动找 Java、拼启动参数、配 FRP、写备份脚本。CraftDock 把这些收进一个终端界面：实例管理、版本下载、启动参数、日志、备份与内网穿透都在同一个窗口里完成。

## 特性

- **实例管理**：多实例隔离，配置与日志分目录存放
- **版本与依赖**：内置下载与 Java 运行时管理
- **终端界面**：无需桌面环境，Server Core 直接可用
- **备份与恢复**：按实例备份，保留最近若干份
- **内网穿透**：内置多家 FRP 服务商配置模板
- **单文件运行**：发布版把依赖打包进 `tui.js` / SEA 可执行文件，目标机不需要 `npm install`

## 构建

```bat
cd src
build.bat
```

脚本会先把 `common` 编译好，再把 daemon 与 TUI 打包到 `production-code\`，并生成 `craftdock-<version>-windows-amd64.zip`。构建需要 Node.js 与 npm。

## 运行

```bat
start-craftdock.bat
```

运行数据在 `data\`（实例配置、服务商配置），日志在 `logs\`，两者都不会被打包进发布产物。

## 目录结构

```text
src/
  common/        共享类型与工具（craftdock-common）
  daemon/        服务端、TUI、实例与 FRP 管理（craftdock-daemon）
  languages/     界面语言包
  build.bat      发布构建
start-craftdock.bat
```

## npm 包

共享层 `craftdock-common` 已发布到 GitHub Packages（作用域 `@server-core-mananger`）：

```bash
npm config set @server-core-mananger:registry https://npm.pkg.github.com
npm install @server-core-mananger/craftdock-common
```

包默认为私有，安装需要带 `read:packages` 的 GitHub Token；如需公开访问，可在组织 Packages 页面把可见性改为 Public。仓库内的 daemon 仍用 `file:../common` 本地链接构建，发布新版本时推 `common-v*` 标签或手动触发 `Publish craftdock-common` 工作流即可。

## 许可

Apache-2.0，版权归 mmm、OrangeArc655743、OrangeArtc0915。完整文本见 [LICENSE](https://github.com/Server-Core-Mananger/craftdock/blob/main/src/LICENSE)。

## 相关项目

- [Server-core-manager](https://github.com/Server-Core-Mananger/Server-core-manager)：Server Core 图形化管理工具
- [scterm](https://github.com/Server-Core-Mananger/scterm)：终端多路复用
- [Textm](https://github.com/Server-Core-Mananger/Textm)：文本 / Word / Excel 编辑器
- [TuiMonitor](https://github.com/Server-Core-Mananger/TuiMonitor)：`scm-top` 资源监控

官网与文档：<https://server-core-mananger.github.io/>
