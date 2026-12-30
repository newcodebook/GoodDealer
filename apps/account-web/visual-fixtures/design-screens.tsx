import { AccessScreen, accessVariants } from "./screens/access-screen";
import { BillingScreen, billingVariants } from "./screens/billing-screen";
import { CloudDataScreen, cloudDataVariants } from "./screens/cloud-data-screen";
import { DevicesScreen, devicesVariants } from "./screens/devices-screen";
import { DownloadScreen, downloadVariants } from "./screens/download-screen";
import { LicenseScreen, licenseVariants } from "./screens/license-screen";
import { SecurityScreen, securityVariants } from "./screens/security-screen";
import { SettingsScreen, settingsVariants } from "./screens/settings-screen";
import { ShellScreen, shellVariants } from "./screens/shell-screen";
import { plannedScreens, type DesignScreen } from "./screen-registry";

/** Planned screens with the designed ones in place; all 9 Account Web screens are now designed. */
export function designScreens(): readonly DesignScreen[] {
  const designed: readonly DesignScreen[] = [
    {
      id: "access",
      group: "门禁",
      title: "登录与注册",
      kitSource: "../desktop/SignIn.jsx",
      backing: "cloud",
      status: "designed",
      variants: accessVariants,
      render: ({ variant, locale }) => <AccessScreen variant={variant} locale={locale} />,
    },
    {
      id: "shell",
      group: "门禁",
      title: "账户壳层",
      kitSource: "AccountShell.jsx",
      backing: "cloud",
      status: "designed",
      variants: shellVariants,
      render: ({ variant, locale }) => <ShellScreen variant={variant} locale={locale} />,
    },
    {
      id: "license",
      group: "账户",
      title: "订阅与许可",
      kitSource: "License.jsx",
      backing: "cloud",
      status: "designed",
      variants: licenseVariants,
      render: ({ variant, locale }) => <LicenseScreen variant={variant} locale={locale} />,
    },
    {
      id: "devices",
      group: "账户",
      title: "设备",
      kitSource: "Devices.jsx",
      backing: "mock",
      status: "designed",
      variants: devicesVariants,
      render: ({ variant, locale }) => <DevicesScreen variant={variant} locale={locale} />,
    },
    {
      id: "billing",
      group: "账户",
      title: "账单与发票",
      kitSource: "Billing.jsx",
      backing: "mock",
      status: "designed",
      variants: billingVariants,
      render: ({ variant, locale }) => <BillingScreen variant={variant} locale={locale} />,
    },
    {
      id: "security",
      group: "安全与数据",
      title: "安全",
      kitSource: "Security.jsx",
      backing: "mock",
      status: "designed",
      variants: securityVariants,
      render: ({ variant, locale, navigate }) => <SecurityScreen variant={variant} locale={locale} navigate={navigate} />,
    },
    {
      id: "cloud-data",
      group: "安全与数据",
      title: "云端数据",
      kitSource: "CloudData.jsx",
      backing: "mock",
      status: "designed",
      variants: cloudDataVariants,
      render: ({ variant, locale, navigate }) => <CloudDataScreen variant={variant} locale={locale} navigate={navigate} />,
    },
    {
      id: "settings",
      group: "其他",
      title: "账户设置",
      kitSource: "AccountSettings.jsx",
      backing: "mock",
      status: "designed",
      variants: settingsVariants,
      render: ({ variant, locale, navigate }) => <SettingsScreen variant={variant} locale={locale} navigate={navigate} />,
    },
    {
      id: "download",
      group: "其他",
      title: "下载客户端",
      kitSource: "Download.jsx",
      backing: "mock",
      status: "designed",
      variants: downloadVariants,
      render: ({ variant, locale, navigate }) => <DownloadScreen variant={variant} locale={locale} navigate={navigate} />,
    },
  ];
  const byId = new Map(designed.map((screen) => [screen.id, screen]));
  return plannedScreens().map((screen) => byId.get(screen.id) ?? screen);
}
