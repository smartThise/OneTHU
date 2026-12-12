/**
 * @onethu/gui —— OneGUI 公开 API（唯一 import 面）
 *
 * 应用代码只允许：
 *   import { Btn, Card, Row, … } from "@onethu/gui";
 *   import "@onethu/gui/gui.css";
 * 别的一律违规（尤其：不要 import 到 src/ 深层路径）。
 */

/* ── ① 风格管线与多语言 ── */
export {
  og,
  installOneGUI,
  StyleDirector,
  SCOPE_TOKENS,
  resolveAxes,
} from "./pipeline/director.js";
export type {
  ThemeRole, OGAxes, OGTheme, OGSkin, OGScheme, OGSchemePref, OGDensity, OGMotion, OGPlatform, OGScopeSpec, ScopeToken, StorageLike,
} from "./pipeline/director.js";
export { OneGUIProvider, Scope, useAxes, useOneGUI, useScheme, useScopeSpec } from "./pipeline/react.js";
export { glassEdge, installGlassRefraction, refractionSupported } from "./pipeline/refraction.js";
export { themeFromVars } from "./pipeline/theme.js";
export { OneGUILocaleProvider, useOneGUILocale, ONE_GUI_ZH_CN, ONE_GUI_EN_US, ONE_GUI_MESSAGE_KEYS } from "./locale.js";
export type { OneGUILocaleProviderProps, OneGUIMessageKey, OneGUIMessages } from "./locale.js";

/* ── ② 组件基类 ── */
export { OneStyle, one, cx, scopeProps, baseDomProps } from "./components/kit.js";
export type { OneBase, BaseDomProps, OGSize, OGTone, OGEmphasis, OGLevel } from "./components/kit.js";

/* ── ③ 基础原语（布局 / 文本 / 面卡 / 按钮 / 小件 / 列表） ── */
export { Stack, Inline, Spacer, Grow } from "./components/layout.js";
export type { StackProps, InlineProps, Gap, Align, Justify } from "./components/layout.js";

export { Text, Section, KeyValue } from "./components/text.js";
export type { TextProps, TextSlot, TextTone, TextWeight, SectionProps, KeyValueProps } from "./components/text.js";

export { Surface, Card, Grid, surfaceClass } from "./components/surface.js";
export type { SurfaceProps, CardProps, GridProps, SurfacePad, SurfaceRadius, GridMin } from "./components/surface.js";

export { Btn, IconBtn, Fab, BtnGroup } from "./components/button.js";
export type { BtnProps, IconBtnProps, FabProps, BtnGroupProps } from "./components/button.js";

export { Icon, Chip, Tag, Badge } from "./components/chip.js";
export type { IconProps, IconSize, ChipProps, BadgeProps } from "./components/chip.js";

export { List, Row, EmptyState, Divider } from "./components/list.js";
export type { ListProps, RowProps, RowSize, EmptyStateProps } from "./components/list.js";

/* ── ④ 表单族 ── */
export {
  Field, Input, TextArea, SearchField, NumberField, Select, Checkbox, Radio, RadioGroup, Switch, Slider, RangeSlider,
} from "./components/form.js";
export type {
  FieldProps, InputProps, TextAreaProps, SearchFieldProps, NumberFieldProps, SelectProps, SelectOption,
  CheckboxProps, RadioProps, RadioGroupProps, SwitchProps, SliderProps, RangeSliderProps,
} from "./components/form.js";

/* ── ⑤ 展示件 ── */
export {
  FocalImage, Avatar, Tile, StatTile, Table, Accordion, AccordionItem, Progress, Ring, Skeleton, Spinner,
  Timeline, Breadcrumb, Pagination, CodeBlock,
} from "./components/display.js";
export type {
  FocalImageProps, AvatarProps, AvatarTone, TileProps, StatTileProps, TableProps, TableColumn, AccordionProps,
  AccordionItemProps, ProgressProps, RingProps, SkeletonProps, SkeletonSize, SpinnerProps,
  TimelineItem, BreadcrumbProps, PaginationProps, CodeBlockProps,
} from "./components/display.js";

/* ── ⑥ 页面模式 ── */
export {
  Page, PageHead, Toolbar, SettingsList, SettingsRow, Tabs, VerticalTabs, Segment, Banner, SectionCard,
  LoadingBlock, DataList, DataRow,
} from "./components/patterns.js";
export type {
  PageProps, PageHeadProps, PageWidth, ToolbarProps, SettingsListProps, SettingsRowProps,
  TabsProps, TabItem, VerticalTabsProps, SegmentProps, SegmentOption, BannerProps, SectionCardProps,
  LoadingBlockProps, DataListProps,
} from "./components/patterns.js";

/* ── ⑦ 浮层族 ── */
export {
  Modal, Sheet, Drawer, Menu, ContextMenu, ActionSheet, Tooltip, Popover,
} from "./components/overlay.js";
export type {
  ModalProps, SheetProps, DrawerProps, MenuProps, MenuAction, MenuItem, ContextMenuProps, ActionSheetProps,
  TooltipProps, PopoverProps, OverlaySide, OverlayAlign, RectLike, OverlayAnchor, Placement,
} from "./components/overlay.js";

/* ── ⑧ 应用壳 ── */
export { AppShell, NavRail, TabStrip, MobileTabBar } from "./components/shell.js";
export type { AppShellProps, NavRailProps, TabStripProps, MobileTabBarProps, ShellTab } from "./components/shell.js";

/* ── ⑨ 图标集 ── */
export * from "./components/icons.js";
