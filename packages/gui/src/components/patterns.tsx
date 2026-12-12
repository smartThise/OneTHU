/* OneGUI · 页面模式统一出口（拆分为 page / settings / tabs / content 四个内聚模块） */
export { Page, PageHead, Toolbar } from "./patterns/page.js";
export type { PageHeadProps, PageProps, PageWidth, ToolbarProps } from "./patterns/page.js";
export { SettingsList, SettingsRow } from "./patterns/settings.js";
export type { SettingsListProps, SettingsRowProps } from "./patterns/settings.js";
export { Segment, Tabs, VerticalTabs } from "./patterns/tabs.js";
export type { SegmentOption, SegmentProps, TabItem, TabsProps, VerticalTabsProps } from "./patterns/tabs.js";
export { Banner, DataList, DataRow, LoadingBlock, SectionCard } from "./patterns/content.js";
export type { BannerProps, DataListProps, LoadingBlockProps, SectionCardProps } from "./patterns/content.js";
export { Row } from "./list.js";
