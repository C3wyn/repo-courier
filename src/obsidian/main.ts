import { Platform, Plugin, requestUrl } from "obsidian";
import { createRepoCourier, type HttpTransport } from "../core";
import { texts } from "../texts";
import { RepoCourierSettingTab } from "./settings-tab";
import { createVaultAccess } from "./vault-access";

const http: HttpTransport = async ({ method, url, headers }) => {
  const response = await requestUrl({ url, method, headers, throw: false });
  return { status: response.status, headers: response.headers, text: response.text };
};

export default class RepoCourierPlugin extends Plugin {
  override onload(): void {
    const courier = createRepoCourier({
      http,
      secrets: this.app.secretStorage,
      store: { load: () => this.loadData(), save: (data) => this.saveData(data) },
      clock: { now: () => new Date() },
      vault: createVaultAccess(this.app.vault),
      defaultDeviceName: platformName(),
    });
    this.addSettingTab(new RepoCourierSettingTab(this.app, this, courier));
  }
}

function platformName(): string {
  if (Platform.isIosApp) return Platform.isPhone ? "iPhone" : "iPad";
  if (Platform.isAndroidApp) return "Android";
  if (Platform.isWin) return "Windows-PC";
  if (Platform.isMacOS) return "Mac";
  return texts.deviceFallback;
}
