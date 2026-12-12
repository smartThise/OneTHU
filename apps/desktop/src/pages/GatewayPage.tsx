import { Btn, Card, Inline, Stack, Tag, Text } from "@onethu/gui";
import { t as i18n, useLocale as useUiLocale } from "../i18n/index.js";
import { PageHead } from "../components/Layout.js";
import { PageAtomStar } from "../components/Collect.js";
import { CampusGatewaySettings } from "../components/CampusGatewaySettings.js";
import { useExperienceMode } from "../state/experienceMode.js";
import { openSettings } from "../state/explorer.js";

/**
 * 校园网关（完整模式一级功能页）：
 * 入口：一级功能区 / 桌面侧栏 / 全局搜索 / 收藏（page=gateway，compactPageAllowed 排除简洁模式）。
 */
export function GatewayPage() {
  useUiLocale();
  const mode = useExperienceMode();

  return (
    <div className="gateway-page">
      <PageHead
        title={i18n("gateway.navLabel")}
        meta={i18n("gateway.pageSubtitle")}
        actions={
          <Inline gap={2} align="center">
            <Tag tone="brand">{i18n("gateway.fullModeBadge")}</Tag>
            <PageAtomStar atomKey="gateway" title={i18n("gateway.navLabel")} />
          </Inline>
        }
      />
      {mode !== "full" ? (
        <Card>
          <Stack gap={3} align="start">
            <Text as="h3" slot="subtitle" weight="semibold">{i18n("gateway.fullModeOnlyTitle")}</Text>
            <Text as="p" slot="body" tone="quiet">{i18n("gateway.fullModeOnlyDesc")}</Text>
            <Btn variant="solid" tone="brand" onClick={() => openSettings("settings")}>
              {i18n("gateway.switchToFull")}
            </Btn>
          </Stack>
        </Card>
      ) : (
        <CampusGatewaySettings standalone />
      )}
    </div>
  );
}
