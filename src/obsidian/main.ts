import { Platform, Plugin, requestUrl } from "obsidian";
import { createRepoCourier, type HttpTransport } from "../core";
import { texts } from "../texts";
import { createSyncTrigger } from "../trigger";
import { RepoCourierSettingTab } from "./settings-tab";
import { StatusModal } from "./status-modal";
import { SyncModal } from "./sync-modal";
import { createDeletionPrompt, showMessage } from "./ui";
import { createVaultAccess } from "./vault-access";

const http: HttpTransport = async ({ method, url, headers }) => {
  const response = await requestUrl({ url, method, headers, throw: false });
  return { status: response.status, headers: response.headers, text: response.text };
};

export default class RepoCourierPlugin extends Plugin {
  override onload(): void {
    const clock = { now: () => new Date() };
    const courier = createRepoCourier({
      http,
      secrets: this.app.secretStorage,
      store: { load: () => this.loadData(), save: (data) => this.saveData(data) },
      clock,
      vault: createVaultAccess(this.app),
      defaultDeviceName: platformName(),
    });
    const confirmDeletions = createDeletionPrompt(this.app, this);
    const openOverview = () => new SyncModal(this.app, courier, confirmDeletions).open();
    const trigger = createSyncTrigger(
      courier,
      { openOverview, confirmDeletions, showMessage },
      clock,
    );
    this.register(() => trigger.stop());
    const openStatus = () => new StatusModal(this.app, courier, () => trigger.manual()).open();
    this.addSettingTab(
      new RepoCourierSettingTab(this.app, this, courier, openOverview, openStatus),
    );
    this.addCommand({ id: "status", name: texts.commandStatus, callback: openStatus });
    this.addRibbonIcon("refresh-cw", texts.commandSync, () => void trigger.manual());
    this.addCommand({
      id: "sync",
      name: texts.commandSync,
      callback: () => void trigger.manual(),
    });
    // iOS pausiert Obsidian oft nur, dann gibt es keinen neuen Start.
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") void trigger.automatic();
    });
    this.app.workspace.onLayoutReady(() => void trigger.automatic());
  }
}

function platformName(): string {
  if (Platform.isIosApp) return Platform.isPhone ? "iPhone" : "iPad";
  if (Platform.isAndroidApp) return "Android";
  if (Platform.isWin) return "Windows-PC";
  if (Platform.isMacOS) return "Mac";
  return texts.deviceFallback;
}
