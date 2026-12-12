/* OneGUI · 展示件统一出口（拆分为 media / tiles / data / progress / nav 五个内聚模块） */
export { Avatar, FocalImage } from "./display/media.js";
export type { AvatarProps, AvatarTone, FocalImageProps } from "./display/media.js";
export { StatTile, Tile } from "./display/tiles.js";
export type { StatTileProps, TileProps } from "./display/tiles.js";
export { Accordion, AccordionItem, Table, Timeline } from "./display/data.js";
export type { AccordionItemProps, AccordionProps, TableColumn, TableProps, TimelineItem } from "./display/data.js";
export { Progress, Ring, Skeleton, Spinner } from "./display/progress.js";
export type { ProgressProps, RingProps, SkeletonProps, SkeletonSize, SpinnerProps } from "./display/progress.js";
export { Breadcrumb, CodeBlock, Pagination } from "./display/nav.js";
export type { BreadcrumbProps, CodeBlockProps, PaginationProps } from "./display/nav.js";
