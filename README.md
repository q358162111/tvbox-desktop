<img src="src/logo.svg" width="88" alt="TVBox 桌面版 Logo">

# TVBox 桌面版

基于 Electron 的 Windows 桌面客户端，兼容常见 TVBox 配置协议，支持点播、直播、本地配置导入、Java/JS 爬虫以及 RTSP 直播转 HLS 播放。

## 免责声明

> **本项目仅用于技术学习与个人研究，不提供、不存储、不分发任何影视、直播或点播资源，也不内置任何可播放的盗版内容或破解接口。**

- 本软件本身不包含任何片源、直播源或内容服务器，所有搜索结果、影片信息、播放地址、直播流、配置文件与爬虫均来自用户自行导入的第三方配置或网络链接。
- 本项目不对第三方配置、爬虫、资源内容的合法性、准确性、完整性及可用性负责，也不对其内容进行审核或背书。
- 用户应自行确保导入的配置及观看内容符合所在地法律法规与版权规定，尊重知识产权，不得将本软件用于商业传播、盗版传播或其他侵权违法活动。
- 因使用本软件或第三方配置、爬虫、资源产生的任何版权纠纷、法律责任或损失，均由使用者自行承担，项目作者不承担任何责任。
- 如相关权利人认为相关内容侵犯其合法权益，请立即停止使用并联系处理。

## 功能特性

- **配置导入**：支持 URL 订阅、本地配置文件、直接粘贴 JSON 文本以及演示配置。
- **配置解析兼容**：参考 Box 的解析方式，支持宽松 JSON（注释、尾随逗号、单引号、无引号 key）、常见混淆/加密配置解码、`video.sites` 结构、`ext` 序列化，以及 `clan://`、`./` 相对路径和 `file://` 本地资源。
- **本地资源联动**：配置中引用的本地 JS 爬虫、ext 文件、`tvlist.txt` 等直播文件可直接读取。
- **点播**：站点切换、分类导航、多维筛选、并发流式搜索、详情与线路/剧集选择、内置播放器播放。
- **爬虫支持**：HTTP CMS、Java `jar` 爬虫（`csp_*`）与 JS 爬虫。
- **直播**：支持 `txt` / `m3u` 订阅与内联频道列表、分组、EPG 节目单模板、线路自动切换。
- **RTSP 播放**：通过本机 `ffmpeg` 将 RTSP 转为 HLS 播放，H.264 优先零转码直通封装，异常时自动回退转码。
- **本机中继**：内置本地 HTTP 中继处理跨域、自定义 User-Agent / Referer 等播放请求头以及 HLS 地址改写。
- **界面**：Windows 风格无边框窗口、深色主题、键盘方向键/Enter/Esc 操作、设置页内置关于信息与免责声明。

## 运行环境

- Windows 10 / 11 x64
- 运行已打包版本：无需安装 Node.js
- 运行源码或构建：Node.js 18+（建议）与 npm
- Java 爬虫（可选）：JRE / JDK 8+，需配置 `JAVA_HOME` 或在 PATH 中可用
- RTSP 播放（可选）：本机 `ffmpeg`，可通过 `FFMPEG_PATH` 指定路径

## 快速开始

### 使用发行包

在 `dist-api/` 目录获取构建产物：

- `TVBox桌面版 安装包 v1.0.0.exe`：安装版
- `TVBox桌面版 便携版 v1.0.0.exe`：便携版

首次打开后进入「设置」导入自己的 TVBox JSON 配置即可使用。配置获取与内容合规由用户自行负责。

### 从源码运行

```bash
npm install
npm start
```

## 构建打包

```bash
npm run dist
```

构建产物输出到 `dist-api/`，包含 NSIS 安装包与便携版可执行文件。

如果构建时 Electron 下载失败，可设置可用镜像后重试，例如（PowerShell）：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
npm run dist
```

## 目录结构

```text
.
├─ main.js                 Electron 主进程与 IPC 接口
├─ preload.js              预加载脚本与安全桥接 API
├─ lib/
│  ├─ config.js            配置读取、解析、解密与规范化
│  ├─ spider.js            点播爬虫（CMS / JS / Java）与结果规范化
│  ├─ live.js              直播源解析、合并与 EPG/图标模板
│  ├─ relay.js             本地媒体中继（请求头、跨域、HLS 改写）
│  ├─ rtsp-hls.js          RTSP 转 HLS 本地服务
│  ├─ java-bridge.js       Java 爬虫桥接
│  └─ store.js             本地存储与缓存目录
├─ java-runtime/           Java 爬虫运行时与 SpiderBridge
├─ src/
│  ├─ index.html           主界面
│  ├─ styles.css           界面样式
│  ├─ app.js               渲染进程逻辑
│  └─ vendor/hls.min.js    HLS 播放库
├─ build/                  打包图标等资源
├─ dist-api/               构建输出目录
└─ package.json
```

## 配置与使用说明

1. 打开「设置」。
2. 通过 URL、本地文件或粘贴 JSON 导入 TVBox 配置。
3. 在「点播」中切换站点、选择分类与筛选条件，或使用顶部搜索框同时搜索所有可搜索站点。
4. 在「直播」中选择分组与频道播放；RTSP 频道会自动转换为 HLS 播放。
5. 点击「清理爬虫缓存」可清理爬虫相关缓存。

## 已知限制

- Java `jar` 爬虫依赖本机 Java 8+，未安装 Java 时仅 CMS / JS 爬虫可用。
- RTSP 播放依赖本机 `ffmpeg`，未安装时 RTSP 直播不可播。
- 第三方源站、直播源或爬虫可能因网络、鉴权、UA、Referer 或服务端变更而失效；本项目不内置也不修复任何第三方内容源。
- 不同站点的筛选、分类与播放规则由其自身配置或爬虫决定，展示效果可能不同。

## 致谢与许可

- 使用 [Electron](https://www.electronjs.org/)、[hls.js](https://github.com/video-dev/hls.js/) 等开源项目，其版权与许可归各自作者所有。
- 本仓库未附商业使用许可，默认保留所有权利，仅供个人学习与技术研究使用。

再次提示：使用本项目及任何第三方配置、爬虫与资源前，请确认你拥有合法使用权限，并自行承担相关责任。
