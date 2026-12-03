# Taskbar Vaults

[English](./README.md) · **简体中文** · [繁體中文](./README.zh-Hant.md)

让每个 Obsidian 仓库（Vault）在 Windows 任务栏里拥有独立的图标、独立的分组，并支持直接固定到任务栏一键重开——就像 Chrome 多配置文件一样自然，不需要安装 Windhawk，也不用挂任何外部后台程序。

![Taskbar Vaults 演示](./assets/taskbar-vaults-demo.gif)

---

## 为什么要做这个插件

在 Windows 上同时开两三个 Obsidian 仓库（比如一个写工作、一个记日常、一个做项目）时，系统会把所有窗口全都叠在同一个紫色 Obsidian 图标底下。每次切换都要悬停找半天，固定到任务栏也只能打开上次关闭的那个库。

其实 Windows 原生就支持通过窗口属性（`AppUserModelID` 和重启参数）把同一个程序拆成独立的任务栏应用。这个插件直接调用 Obsidian 底层 Electron 提供的原生接口，按仓库写入这些属性，装完即用，不依赖任何第三方常驻工具。

## 主要功能

- **开箱即用**：在仓库里启用后立刻拆分任务栏分组，并自动生成一个清爽的字母/汉字徽章图标，不用折腾配置就能一眼区分不同仓库。
- **好用的可视化设置**：在 **设置 → Taskbar Vaults** 里可以直接预览实际任务栏大小的效果，并随时切换三种模式：
  - **自动徽章（Auto badge）**：支持 1–2 个字母、单个汉字或 Emoji，内置 10 组预设配色，也可以自选颜色与圆角/圆形外观。
  - **自定义图片（Custom image）**：点击选择或直接拖入 `.ico`、`.png`、`.jpg`、`.webp`、`.svg` 图片。非 `.ico` 图片会在本地自动转成多分辨率 `.ico` 并保存在插件目录内——哪怕之后清空了“下载”文件夹，固定在任务栏的图标也不会失效。
  - **保留 Obsidian 默认图标**：既可以纯保留原版图标仅拆分分组，也可以在紫晶图标的**右上角纯透明叠加**自定义图片或徽章，一眼认出对应仓库。
- **固定到任务栏并直达指定仓库**：右键任务栏上的仓库图标，点击 **固定到任务栏**。哪怕把所有 Obsidian 窗口全部关闭，下次点这个固定图标也会直接打开对应仓库，并且稳稳归位到同一格，不会重复弹出第二个图标。
- **独立弹窗自动归组**：从当前仓库拖出的 Pop-out 独立标签窗口会自动归入同一个任务栏图标下（可在设置中按需关闭）。
- **中文与重名仓库友好**：完整支持中文、日文、韩文、空格及特殊符号的仓库名；底层根据仓库路径生成稳定哈希，两个不同目录下的同名仓库也不会互相冲突。
- **仅在 Windows 生效，跨平台同步安全**：在 macOS 或 Linux 上会自动静默跳过、不报错，放心同步 `.obsidian` 目录。

## 快速上手

1. 在需要独立显示的仓库中安装并启用 **Taskbar Vaults**。
2. 打开 **设置 → Taskbar Vaults**，挑选徽章颜色、修改文字，或直接拖入你喜欢的图片作为图标。
3. *（可选）* 右键任务栏上新出现的仓库图标，选择 **固定到任务栏**。

> **改了图标但固定在任务栏的旧图标没变？**  
> Windows 会强缓存已固定图标的快捷方式。你在设置里换图时，当前运行中的窗口图标会立刻刷新；如果想让“已固定”的图标也同步更新，只需右键 **从任务栏取消固定**，再重新 **固定到任务栏** 即可。

## 命令面板

- `Taskbar Vaults: Re-apply taskbar identity`：重新生成当前图标并向本仓库所有已打开窗口重新应用任务栏属性。
- `Taskbar Vaults: Pick custom taskbar icon`：直接唤起文件选择框更换当前仓库图标。

## 隐私与本地运行

- 零网络请求、零统计上报、零原生二进制依赖。
- 所有转换和配置完全在本地完成，仅读写当前仓库的 `.obsidian/plugins/taskbar-vaults/` 目录。
- 关闭或卸载插件时，会自动把窗口的 `AppUserModelID` 还原为默认的 `obsidian`。

## 手动安装

1. 前往 GitHub Releases 下载最新版的 `main.js`、`manifest.json` 和 `styles.css`。
2. 放入 `<你的仓库>/.obsidian/plugins/taskbar-vaults/` 目录。
3. 重启 Obsidian（或重新加载插件），在 **设置 → 第三方插件** 中启用 **Taskbar Vaults**。

## 从源码构建

需要 Node.js 20+：

```bash
npm install
npm test
npm run build
```

部署到本地测试仓库：

```bash
node scripts/deploy-local.mjs --vault "C:\Vaults\Alpha" --enable
```

在 Windows 上检查已打开 Obsidian 窗口的 Win32 任务栏属性：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify-win32.ps1
```

## 致谢

- 感谢社区支持：https://linux.do

## 开源协议

[MIT](./LICENSE)
