# OneTHU 0.11.5

[English](en/release-0.11.5.md) · [下载安装包](https://github.com/smartThise/OneTHU/releases/tag/v0.11.5)

0.11.5 重做了桌面与手机的界面外壳，并更新了选课、校园会话和本机 Gateway。极简、实用、完整三种模式都可以继续使用。

## 界面与 Android

- **OneGUI 液态玻璃**随窗口宽度调整布局。macOS 提供原生玻璃和窗口控件集成，Windows 与 Android 根据宿主能力选择渲染方式。可在「设置 → 外观」调整材质。旧版预览图仍可用于认识各模式的功能入口。
- **手机横滑栏**的轨道、滑块与文字现在采用成对的主题色。任务页切换标签时，滑块测量前后都能看清文字。设置页顶部的分段栏也使用独立底色。Android 系统状态栏的图标颜色随外观调整。
- **Android 实时通知**可显示即将开始的课程和临近的作业截止。通知权限和设备厂商的系统支持决定锁屏、状态栏或灵动岛的显示效果。

## 登录与网络学堂

应用从后台返回或刷新数据时，会尝试验证并恢复本机校园会话。恢复成功后，原页面继续更新数据。学校要求重新登录或二次验证时，应用会显示对应步骤。

网络学堂课程、作业、公告和资料继续拥有各自的页面。清小搭、雨课堂、云盘等外部服务按各自的授权状态工作。

## 选课

选课工作台按教务阶段展示状态。正式选课可查看各志愿的估算概率，课表色块用绿、黄、红提示录取机会。暂存和草稿支持记录志愿，提交或调整后以教务系统回读的结果为准。概率是按当前数据计算的估计值。

## 本机 Gateway 与命令行

桌面完整模式可搜索「OneTHU Gateway」打开独立功能页，在应用内管理本机代理、站点和接管提示。初次设置按界面分别确认本地监听、根证书信任和系统代理。兼容性因系统、代理配置和目标应用而异。见 [Gateway 架构与平台范围](https://github.com/smartThise/OneTHU/blob/v0.11.5/docs/architecture/gateway.md)。

独立 CLI 和 SDK 同步到 0.11.5。macOS ARM64 与 Windows x64 可按需安装带运行时的 CLI 压缩包。见 [CLI、SDK 与 MCP](onethu-cli.md)。

## 升级

从 [发布页](https://github.com/smartThise/OneTHU/releases/tag/v0.11.5) 下载 macOS Apple Silicon、Windows x64 或 Android ARM64 安装包。Android 官方签名包可覆盖安装在原来的 OneTHU 上。安装与排障见 [快速上手](getting-started.md) 和 [隐私与排障](privacy-and-troubleshooting.md)。
