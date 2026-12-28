import { type App, type Plugin, PluginSettingTab, Setting } from "obsidian";
import type { ConnectionState, RepoCourier, Repository } from "../core";
import { problemMessage, texts } from "../texts";

interface Message {
  text: string;
  isError: boolean;
}

export class RepoCourierSettingTab extends PluginSettingTab {
  private connection: ConnectionState = {
    hasToken: false,
    repo: null,
    branch: null,
    deviceName: "",
  };
  private repositories: Repository[] | null = null;
  private branches: string[] | null = null;
  private message: Message | null = null;
  private tokenDraft = "";
  private busy = false;

  constructor(
    app: App,
    plugin: Plugin,
    private readonly courier: RepoCourier,
    private readonly openOverview: () => void,
    private readonly openStatus: () => void,
  ) {
    super(app, plugin);
  }

  // `display` statt `getSettingDefinitions`, weil Letzteres erst ab Obsidian 1.13 existiert.
  override display(): void {
    this.message = null;
    this.render();
    void this.run(() => this.loadLists());
  }

  override hide(): void {
    this.tokenDraft = "";
  }

  /** Führt eine Aktion aus und sperrt solange die Bedienelemente. */
  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.render();
    try {
      await action();
    } finally {
      this.busy = false;
      this.connection = await this.courier.state();
      this.render();
    }
  }

  private async loadLists(): Promise<void> {
    this.repositories = null;
    this.branches = null;
    this.connection = await this.courier.state();
    if (!this.connection.hasToken) return;

    const repositories = await this.courier.listRepositories();
    if (!repositories.ok) return this.showError(problemMessage(repositories.problem));
    this.repositories = repositories.value;
    if (repositories.value.length === 0) return this.showError(texts.repoNone);

    if (!this.connection.repo) return;
    const branches = await this.courier.listBranches(this.connection.repo);
    if (!branches.ok) return this.showError(problemMessage(branches.problem));
    this.branches = branches.value;
  }

  /** Ein Hinweis, der beim Laden der Listen entstanden ist, bleibt stehen. */
  private showSuccess(text: string): void {
    if (!this.message?.isError) this.message = { text, isError: false };
  }

  private showError(text: string): void {
    this.message = { text, isError: true };
  }

  private async saveToken(): Promise<void> {
    if (!this.tokenDraft.trim()) return;
    this.message = { text: texts.checking, isError: false };
    this.render();
    const { stored, check } = await this.courier.saveToken(this.tokenDraft);
    this.tokenDraft = "";
    if (stored) await this.loadLists();
    if (check.ok) {
      this.showSuccess(texts.tokenOk(check.value.login));
    } else {
      const outcome = stored ? texts.tokenStoredAnyway : texts.tokenNotStored;
      this.showError(`${problemMessage(check.problem)} ${outcome}`);
    }
  }

  private async checkToken(): Promise<void> {
    this.message = { text: texts.checking, isError: false };
    this.render();
    const check = await this.courier.checkToken();
    await this.loadLists();
    if (check.ok) this.showSuccess(texts.tokenOk(check.value.login));
    else this.showError(problemMessage(check.problem));
  }

  private async selectRepository(repo: string): Promise<void> {
    this.message = null;
    const result = await this.courier.selectRepository(repo);
    if (result.ok) this.branches = result.value.branches;
    else this.showError(problemMessage(result.problem));
  }

  private async selectBranch(branch: string): Promise<void> {
    const result = await this.courier.selectBranch(branch);
    this.message = result.ok ? null : { text: problemMessage(result.problem), isError: true };
  }

  private render(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("repo-courier-settings");

    this.renderTokenHelp(containerEl);
    this.renderToken(containerEl);
    if (this.message) {
      containerEl.createDiv({
        cls: this.message.isError
          ? "repo-courier-message repo-courier-error"
          : "repo-courier-message",
        text: this.message.text,
        attr: { role: "status" },
      });
    }
    if (this.connection.hasToken) {
      this.renderRepository(containerEl);
      this.renderBranch(containerEl);
    }
    this.renderDeviceName(containerEl);
    if (this.connection.hasToken && this.connection.repo) this.renderSync(containerEl);
    this.renderStatus(containerEl);
  }

  private renderStatus(parent: HTMLElement): void {
    new Setting(parent)
      .setName(texts.statusName)
      .setDesc(texts.statusDesc)
      .addButton((button) =>
        button.setButtonText(texts.statusButton).onClick(() => this.openStatus()),
      );
  }

  private renderDeviceName(parent: HTMLElement): void {
    new Setting(parent)
      .setName(texts.deviceName)
      .setDesc(texts.deviceDesc)
      .addText((text) =>
        text
          .setValue(this.connection.deviceName)
          .setDisabled(this.busy)
          .onChange(async (value) => {
            const result = await this.courier.setDeviceName(value);
            if (!result.ok) this.showError(problemMessage(result.problem));
            this.connection = await this.courier.state();
          }),
      );
  }

  private renderSync(parent: HTMLElement): void {
    new Setting(parent)
      .setName(texts.syncName)
      .setDesc(texts.syncDesc)
      .addButton((button) =>
        button
          .setButtonText(texts.syncButton)
          .setCta()
          .setDisabled(this.busy)
          .onClick(() => this.openOverview()),
      );
  }

  private renderTokenHelp(parent: HTMLElement): void {
    const help = parent.createDiv({ cls: "repo-courier-help" });
    help.createEl("p", { text: texts.tokenHelpIntro });
    const list = help.createEl("ul");
    for (const step of texts.tokenHelpSteps) list.createEl("li", { text: step });
    help.createEl("p").createEl("a", {
      text: texts.tokenHelpLink,
      href: "https://github.com/settings/personal-access-tokens/new",
    });
    help.createEl("p", { text: texts.tokenHelpStorage });
  }

  private renderToken(parent: HTMLElement): void {
    const setting = new Setting(parent)
      .setName(texts.tokenName)
      .setDesc(this.connection.hasToken ? texts.tokenStored : texts.tokenMissing)
      .setClass("repo-courier-token")
      .addText((text) => {
        text
          .setPlaceholder(texts.tokenPlaceholder)
          .setValue(this.tokenDraft)
          .setDisabled(this.busy)
          .onChange((value) => (this.tokenDraft = value));
        Object.assign(text.inputEl, {
          type: "password",
          autocomplete: "off",
          autocapitalize: "off",
          spellcheck: false,
        });
        text.inputEl.setAttribute("autocorrect", "off");
      })
      .addButton((button) =>
        button
          .setButtonText(texts.tokenSave)
          .setCta()
          .setDisabled(this.busy)
          .onClick(() => this.run(() => this.saveToken())),
      );
    if (this.connection.hasToken) {
      setting.addButton((button) =>
        button
          .setButtonText(texts.tokenCheck)
          .setDisabled(this.busy)
          .onClick(() => this.run(() => this.checkToken())),
      );
    }
  }

  private renderRepository(parent: HTMLElement): void {
    const { repo } = this.connection;
    new Setting(parent)
      .setName(texts.repoName)
      .setDesc(this.busy && !this.repositories ? texts.loading : texts.repoDesc)
      .addDropdown((dropdown) => {
        dropdown.addOption("", texts.repoChoose);
        for (const item of this.repositories ?? []) {
          dropdown.addOption(
            item.fullName,
            item.private ? texts.repoPrivate(item.fullName) : item.fullName,
          );
        }
        // Die gespeicherte Auswahl bleibt sichtbar, auch wenn die Liste nicht geladen ist.
        if (repo && !this.repositories?.some((item) => item.fullName === repo)) {
          dropdown.addOption(repo, repo);
        }
        dropdown
          .setValue(repo ?? "")
          .setDisabled(this.busy)
          .onChange((value) => {
            if (value) void this.run(() => this.selectRepository(value));
          });
      })
      .addExtraButton((button) =>
        button
          .setIcon("refresh-cw")
          .setTooltip(texts.repoReload)
          .setDisabled(this.busy)
          .onClick(() => {
            this.message = null;
            void this.run(() => this.loadLists());
          }),
      );
  }

  private renderBranch(parent: HTMLElement): void {
    const { repo, branch } = this.connection;
    if (!repo) return;
    new Setting(parent)
      .setName(texts.branchName)
      .setDesc(texts.branchDesc)
      .addDropdown((dropdown) => {
        const branches = new Set(this.branches ?? []);
        if (branch) branches.add(branch);
        for (const name of branches) dropdown.addOption(name, name);
        dropdown
          .setValue(branch ?? "")
          .setDisabled(this.busy || !this.branches)
          .onChange((value) => void this.run(() => this.selectBranch(value)));
      });
  }
}
