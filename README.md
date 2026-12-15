# Hydro Theme Studio 4.2.0 · 非侵入式全站主题管理

入口：**控制面板 → 属性 → 全站主题管理**（`/manage/theme-studio`）。仅具有系统编辑权限 `PRIV_EDIT_SYSTEM` 的管理员可读写配置。所有域、管理员、普通账号与未登录访客统一使用本站主题；不向个人用户开放主题切换。

**先体验**：完整解压后打开 `preview.html`。离线演示包含配色主题和可编辑的 CSS 示例，可以试上传示例、修改 CSS、调整排期、模拟保存和紧急恢复。演示不连接 Hydro，刷新后重置；ZIP 上传、图片加载和主题包下载需要在 Hydro 中运行。

## 非侵入式保证

- **不改 Hydro 源码和依赖**：只作为一个 addon 目录运行，不修改 `hydrooj`、`@hydrooj/ui-default`、Caddy、PM2 配置或系统服务文件。
- **不写数据库**：不读写 MongoDB 任何集合，不创建 `hydro_theme_studio*` 集合，不修改 `user`、`system`、`domain` 等现有数据，也不改写任何用户的个人主题偏好。
- **仅运行时生效**：路由、控制面板注入、个人主题入口屏蔽、页面渲染钩子都注册在插件自己的 Cordis 上下文中，只影响插件加载期间。原生明暗只写入本次请求的临时 `User` 副本，不持久化。
- **数据只在插件目录内**：首次保存或上传素材时，数据只写到插件自己的 `data/` 目录（目录 `0700`、文件 `0600`）：`data/store.json` 保存配置与主题清单，`data/assets/<sha256>` 保存图片素材。没有外部数据库、缓存表或用户级残留。
- **删除即还原**：从 `addon.json` 移除插件、删除插件目录（包括其中的 `data/`）并重新加载/重启 Hydro 后，Hydro 回到安装前原样：不再注入样式或 UiContext、页脚个人主题菜单与偏好页主题项恢复、原生 `/set_theme/:theme` 与个人设置照常工作，没有数据库记录或图片素材需要清理。仅移除注册但保留目录时，`data/` 只是磁盘上的闲置文件，不参与运行。
- **运行中降级**：已打开的页面在同步失败或插件不可用时移除 `#hydro-theme-studio-theme` 样式；刷新页面即回到原版页面（个人主题菜单由前端加载时移除，需刷新恢复）。

> 生产部署应通过备份插件目录来保护 `data/`；升级时替换代码但保留 `data/` 即可继续使用原主题。彻底卸载时不要保留 `data/`，以免主题包图片留在磁盘。

## 功能列表

| 功能 | 说明 |
| --- | --- |
| 全站主题 | 管理员统一选择 Hydro 原生浅色、原生深色、配色主题或 CSS 主题；所有账号与访客一致，不对外开放个人切换。 |
| 主题库 | 1–64 个主题，可混合配色与 CSS。支持上传 ZIP/单个 CSS/配色 JSON、复制新建、改名、切换原生底色、调色、CSS 编辑、下载、删除。默认主题或任意排期引用的主题不可删除。 |
| CSS 主题包 | 上传 `.zip`（最多 5 MiB）：`theme.json` + `style.css` + 可选 `assets/` 栅格图片。严格校验并拒绝路径穿越、压缩炸弹、损坏 CRC、重复条目、伪装图片、外部资源和脚本函数。完整规范见 **[THEME_STANDARD.md](THEME_STANDARD.md)**。 |
| 单个 CSS 文件 | 上传 `.css`（≤ 256 KiB），不能引用图片；作为 `custom` ID、浅色底、无素材的 CSS 主题加入草稿，可继续在线编辑、改名和切换底色。 |
| CSS 在线编辑 | 选中 CSS 主题后编辑 `style.css`、选择 Hydro 原生浅色/深色底、实时 iframe 预览，保存时重新校验。 |
| 素材托管 | 图片按 SHA-256 保存到 `data/assets/`，响应带图片 MIME、`nosniff` 与不可变缓存；只公开已保存主题引用的合法素材，草稿素材不可公开读取。下载按钮把已保存 CSS 主题重新打包为标准 ZIP。 |
| 排期 | 最多 200 条，新增/删除/启停/换主题/排序，设置起止日期时间与优先级。一次性用日期选择器，每年重复用 `MM-DD`，可跨年。 |
| 时间与冲突 | 服务器北京时间 UTC+8，精确到分钟，含首尾分钟，默认 00:00–23:59。跨多天为连续区间。仅公历，平年单独的 02-29 不触发。优先级 -9999 到 9999，大者优先，同分靠前，无匹配用全站默认。 |
| 初始配置 | 默认 Hydro 原生浅色；灯火 2027-01-01 至 01-03，优先级 10；冬霜每年 12-24 至次年 01-02，优先级 5，初始停用。 |
| 预览 | 独立 iframe 展示选中主题和指定北京时间命中的排期，不影响访客；CSS 语法错误在预览和保存时提示。 |
| 保存与冲突 | 「保存并发布」一次提交并重新校验，包括确认素材已经上传。独占锁+版本号防止并发覆盖；冲突时拒绝并提示导出草稿、刷新合并。 |
| 紧急恢复 | 后台顶部按钮或独立无 JavaScript 页面 `/manage/theme-studio/emergency`：立即固定为 Hydro 原生浅色并关闭自动排期，保留主题库、排期和素材；配置损坏时也可恢复。 |
| 控制面板隔离 | 管理页面路径含 `/manage` 时不注入自定义 CSS，避免坏主题遮住恢复入口。 |
| 备份 | JSON 导出开关、默认主题、主题清单、CSS 文本、素材元数据和排期（≤ 2 MiB）；导入后替换草稿，保存才生效。JSON 不含图片二进制，完整备份请复制插件 `data/` 目录或下载各主题 ZIP。 |

## 与 Hydro 的集成

对照 `hydrooj@5.1.1` / `@hydrooj/ui-default@4.59.1` 开发并在 HydroOJ 5.0.7 / ui-default 4.58.5 服务器上通过安装包自带测试。Hydro 原生 `/set_theme/:theme` 只写当前账号；插件在渲染前把全站结果写入本次请求的 `handler.user.theme`，由默认模板输出原生 `theme--light` / `theme--dark`、Mantine 颜色方案和 `UserContext`。配色与 CSS 都是原生主题之上的装饰层。

插件仅在加载期间：移除前端页脚个人主题菜单、过滤偏好设置里的 `theme`、拒绝 `/set_theme/:theme`（403）、保存个人设置时忽略 `theme`；不删除或改写已有个人值，移除插件后原功能恢复。`/theme-studio/current` 只返回当前原生模式、当前装饰 CSS 和下次复核间隔；`/theme-studio/asset/:theme/:file` 只提供已保存主题引用的合法图片，不提供配置或脚本。

新页面由服务器渲染原生模式，已打开的可见页面约每分钟同步，临近切换边界会提前复核，切回标签页也会检查。管理页不注入自定义 CSS。前台同步失败时移除装饰样式并重试；打印或系统强制颜色模式不应用。只在初始化时读取主题的组件需重新打开页面。

## 安装、升级与卸载

以运行 Hydro 的账户操作（以下假设 `root`），不需要额外 npm 依赖，使用默认前端标准模式。

### 安装

1. 确认服务器没有同时加载其他同名插件或旧单文件版：原始单文件版先备份并移出 `frontend/`；2.0/3.0/4.0 以及旧名 `hydro-calendar` 插件先备份并移出扫描目录，**不要同时加载两版**。
2. 上传 `hydro-theme-studio-4.2.0.zip` 至主目录，整目录安装：

```sh
cd "$HOME"
unzip hydro-theme-studio-4.2.0.zip
# 确认 $HOME/hydro-theme-studio 直接包含 index.js、package.json、lib/、public/、templates/
hydrooj addon add "$HOME/hydro-theme-studio"
hydrooj addon list
pm2 restart hydrooj
```

Hydro 启动时会把各 addon 的 `public/` 通用资源复制到 `~/.hydro/static`，重启会清空重建；删除插件后其中的 `hydro-theme-studio/` 资源随下次启动清除，不影响其他插件。

3. 系统管理员强制刷新后进入 `/manage/theme-studio`。Docker 部署需注册容器内持久化挂载路径并重启所有 Web 实例。自定义前端、其他 Hydro 版本、严格 CSP 或静态资源代理需核对兼容性。
4. 自 4.1 起使用插件目录内 `data/`，**不读取也不迁移** 2.0–4.0 的 MongoDB 配置；若旧版有数据，请先备份并导出主题 ZIP/配置，再在新版后台重新上传。首次安装或升级代码后需要重启加载路由和前端脚本。

### 升级

备份整个插件目录（尤其 `data/`），解压新版本到新目录，恢复原 `data/` 到新目录，先 `hydrooj addon remove "$HOME/hydro-theme-studio"` 再 `hydrooj addon add "$HOME/hydro-theme-studio"`，最后重启 Hydro。不要删除旧目录直到新版本验收完成。

### 从旧名 `hydro-calendar` 迁移

4.2.0 起插件包名、目录、静态资源路径和后台地址统一改为 `hydro-theme-studio`，新旧插件不能同时加载：

```sh
# 1. 先备份旧插件目录（包含其中的 data/）
cp -a "$HOME/hydro-calendar" "$HOME/hydro-calendar.backup"
# 2. 从 Hydro 注册表移除旧插件并移出旧目录
hydrooj addon remove "$HOME/hydro-calendar"
mv "$HOME/hydro-calendar" "$HOME/hydro-calendar.disabled"
# 3. 解压新包并迁移私有数据
cd "$HOME" && unzip hydro-theme-studio-4.2.0.zip
cp -a "$HOME/hydro-calendar.disabled/data" "$HOME/hydro-theme-studio/data"  # 旧目录没有 data/ 时跳过
# 4. 注册新插件并重启
hydrooj addon add "$HOME/hydro-theme-studio"
pm2 restart hydrooj
```

新后台入口为 `/manage/theme-studio`，旧 `/manage/calendar` 不再注册；主题配置与素材格式未变，`data/` 可直接沿用。确认新版本工作正常后再自行清理备份目录。

### 卸载（恢复原样）

1. 可选：在后台导出配置、下载需要的主题 ZIP，或备份插件 `data/`。
2. 执行：

```sh
hydrooj addon remove "$HOME/hydro-theme-studio"
rm -rf "$HOME/hydro-theme-studio"    # 确认路径无误；同时删除插件自己的 data/
pm2 restart hydrooj
```

3. 重启后 Hydro 不再加载任何插件代码：主题样式、路由、控制面板菜单、个人主题限制全部消失，个人偏好和 `/set_theme/:theme` 恢复原生行为；MongoDB 从未被本插件写入，无需清理数据库。若仅暂停使用，可先停用所有排期并选择原生浅色；若要保留插件但临时停用，可从 `addon.json` 移除注册并重启，`data/` 会保留在磁盘。

## 测试与验收

- 在解压目录运行 `node --test test.cjs`（推荐 Node.js 22+）。共 16 项：原生/定时逻辑、配置校验、CSS 白名单与素材规则、ZIP 解析/写入与恶意包拒绝、上传/保存/素材读取/下载权限、私有文件存储跨重载与删除后默认恢复、紧急恢复、个人切换拦截、管理页 CSS 隔离与前台同步。测试不提供 `ctx.db`，任何数据库访问都会失败；仍使用模拟接口，不等于真实 Hydro 服务器联调。
- 上线验收：先备份插件目录和 `data/`；选择固定原生深色，检查管理员、普通账号、无痕访客 `<html class="… theme--dark">`，个人偏好与页脚无切换入口，`/set_theme/light` 返回 403，普通账号不能进入主题管理和上传/下载/恢复接口，个人其他设置可保存。上传 `examples/spring-css.zip`，在草稿预览带纹理背景，保存并发布后刷新前台，检查 `/theme-studio/asset/spring-css/pattern.png` 加载及 `<data目录>/assets/` 文件生成；确认 MongoDB 没有新增集合。再停用并确认样式移除；测试紧急恢复按钮与 `/manage/theme-studio/emergency`。卸载后确认页面、个人菜单、`/set_theme/light` 与数据库均无插件残留。
- 故障处理：检查 `hydrooj addon list`、`pm2 logs hydrooj --lines 80 --nostream`、系统编辑权限、`/hydro-theme-studio/admin.js`、`/hydro-theme-studio/core.js`、`/hydro-theme-studio/admin.css` 是否可加载、静态缓存与反向代理 Host。保存失败检查插件目录写权限（运行 Hydro 的用户需能写 `data/`）。任何主题遮挡页面时打开 `/manage/theme-studio/emergency` 恢复。

## 许可证

本项目沿用仓库根目录 `LICENSE` 中的 **Mozilla Public License Version 2.0 (MPL-2.0)**。分发或修改时请保留该许可证文件及其声明。
