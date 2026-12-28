# 生活 · 食堂

在「生活」中打开「食堂」。选择一个餐段，搜索菜名，或选食堂、楼层和窗口。点「浏览全部菜单」可直接按标价、计价单位筛选。点星标收藏的是当前供应位置，清除本机站点数据会清掉收藏。

## 数据范围

2026 年 12 月实拍覆盖 9 个食堂、16 个有菜单的楼层。按菜单编号和价格去重后有 2,244 个条目，展开到各供应位置有 2,347 条。早餐目前只有听涛园。夜宵包括玉树园二层和清芬园负一层的清青快餐。自动模式按北京时间和记录的营业时间筛选，未匹配时显示全部。现场可能改价或售罄。

- 菜名和窗口名沿用现场中文。没有单位的价签只显示金额。称重菜可选相同单位后比较，标价不代表整份餐费。
- [菜单数据](../apps/desktop/src/pages/dining/menu.json)按菜单分组保存。每组共享食堂、楼层、餐段和采集日期，单个菜可以覆盖日期和原始分组名。金额用整数分，0 表示价签明确免费。
- [查询逻辑](../apps/desktop/src/pages/dining/catalog.ts)用 `uid@code` 标识供应。两处窗口即使同名同价也可以各自收藏。改价时保留这两个标识。窗口未确认的菜只显示食堂和楼层，可从详情回到本层菜单。只有核实过的窗口参与窗口筛选和搜索。
- [生成脚本](../tools/dining-menu.mjs)从采集导出文件读取 `rows` 和 `hours`。缺价、待核对、暂停供应和只有建议零售价的记录留在采集端，不打包照片。导出文件仅在批量更新时需要。运行、构建和测试不需要数据库或采集目录。

## 开发与验证

按 [README](../README.md) 准备工作区，在仓库根目录使用 Node 24 执行。

```sh
pnpm --filter @onethu/desktop dev --host 127.0.0.1 --port 15383 --strictPort
```

打开[食堂首页](http://127.0.0.1:15383/?explorer-preview=page&page=life&params=%7B%22lifeTab%22%3A%22dining%22%7D)。搜「澜园三层 水煮肉片」并选择 20 元内，应留下 18 元的小份。夜宵搜「玉树园 饺子」应有四条结果。切换到其他生活栏目后再返回，原筛选应保留。

```sh
node --import ./tools/ts-resolve-register.mjs tools/dining-test.mjs
pnpm --filter @onethu/desktop typecheck
pnpm --filter @onethu/desktop build
```

开发服务运行时，可在另一个终端运行 `node tools/dining-browser-test.mjs`。这项可选测试需要 Playwright 和 Chromium。可通过 `ONETHU_PLAYWRIGHT_PATH` 指定 Playwright 的入口文件，通过 `CHROME_BIN` 指定本机浏览器。测试使用临时浏览器环境，只访问本机开发服务。

维护者如有原始导出文件，可用 `node tools/dining-menu.mjs path/to/snapshot.json --check` 比对菜单。去掉 `--check` 将重新生成文件。更新时核对数据差异，再调整测试里的样本数量和价格。
