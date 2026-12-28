import { Plugin, requestUrl } from "obsidian";
import { createRepoCourier, type HttpTransport } from "../core";
import { RepoCourierSettingTab } from "./settings-tab";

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
    });
    this.addSettingTab(new RepoCourierSettingTab(this.app, this, courier));
  }
}
