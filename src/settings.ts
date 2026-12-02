import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { deriveDefaultBadgeColor, deriveDefaultBadgeText } from "./identity.ts";
import type TaskbarVaultsPlugin from "./main.ts";
import {
  BADGE_COLOR_PRESETS,
  type BadgeShape,
  type IconMode,
  type ImageFitMode,
} from "./types.ts";
import { isWindowsPlatform } from "./win-taskbar.ts";

interface ModeCardOption {
  mode: IconMode;
  title: string;
  desc: string;
}

const MODE_OPTIONS: readonly ModeCardOption[] = [
  {
    mode: "auto-badge",
    title: "Auto badge",
    desc: "Clean monogram or emoji icon generated automatically.",
  },
  {
    mode: "custom-image",
    title: "Custom image",
    desc: "Use any .ico, .png, .jpg, .webp, or .svg file.",
  },
  {
    mode: "obsidian-default",
    title: "Obsidian default",
    desc: "Split taskbar group only, keeping the standard icon.",
  },
];

export class TaskbarVaultsSettingTab extends PluginSettingTab {
  plugin: TaskbarVaultsPlugin;
  private debounceTimer: number | null = null;

  constructor(app: App, plugin: TaskbarVaultsPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  hide(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private scheduleRefresh(regenerateIcon: boolean): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      void this.plugin.saveSettings().then(async () => {
        await this.plugin.refreshTaskbar({
          regenerateIcon,
          notify: false,
          forceTaskbarRefresh: true,
        });
        this.refreshPreviewOnly();
      });
    }, 240);
  }

  private refreshPreviewOnly(): void {
    const previewContainer = this.containerEl.querySelector<HTMLElement>(".tv-preview-slot");
    if (previewContainer) {
      previewContainer.empty();
      this.renderPreviewCard(previewContainer);
    }
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    this.plugin.registerAuxiliaryWindow(containerEl.win);

    const header = containerEl.createDiv({ cls: "tv-header" });
    const headerLeft = header.createDiv({ cls: "tv-header-left" });
    headerLeft.createEl("h2", { cls: "tv-header-title", text: this.plugin.manifest.name });
    headerLeft.createSpan({
      cls: "tv-version-badge",
      text: `v${this.plugin.manifest.version}`,
      attr: { title: `Installed version ${this.plugin.manifest.version} (min Obsidian ${this.plugin.manifest.minAppVersion})` },
    });

    if (!isWindowsPlatform()) {
      const banner = containerEl.createDiv({ cls: "tv-platform-banner" });
      banner.createEl("strong", { text: "Windows only: " });
      banner.appendText(
        `Taskbar Vaults relies on Windows AppUserModelID APIs and stays inactive on ${process.platform}. Your settings remain safely stored if you sync this vault to a Windows PC.`,
      );
    }

    const previewSlot = containerEl.createDiv({ cls: "tv-preview-slot" });
    this.renderPreviewCard(previewSlot);

    new Setting(containerEl)
      .setName("Enable taskbar separation")
      .setDesc("Give this vault its own Windows taskbar group and relaunch shortcut.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enabled).onChange(async (value) => {
          this.plugin.settings.enabled = value;
          await this.plugin.saveSettings();
          await this.plugin.refreshTaskbar({ regenerateIcon: false, notify: false });
          this.display();
        }),
      );

    new Setting(containerEl)
      .setName("Group pop-out windows")
      .setDesc("Keep detached tab windows from this vault under the same taskbar icon.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.applyToPopouts).onChange(async (value) => {
          this.plugin.settings.applyToPopouts = value;
          await this.plugin.saveSettings();
          await this.plugin.refreshTaskbar({ regenerateIcon: false, notify: false });
          this.refreshPreviewOnly();
        }),
      );

    new Setting(containerEl).setName("Taskbar icon").setHeading();
    this.renderModeCards(containerEl);

    if (this.plugin.settings.iconMode === "auto-badge") {
      this.renderAutoBadgeSection(containerEl);
    } else if (this.plugin.settings.iconMode === "custom-image") {
      this.renderCustomImageSection(containerEl);
    }

    new Setting(containerEl).setName("Label and pinning").setHeading();

    new Setting(containerEl)
      .setName("Taskbar display name")
      .setDesc("Label shown on the taskbar tooltip and pinned shortcut. Leave empty to use the vault name.")
      .addText((text) =>
        text
          .setPlaceholder(this.app.vault.getName())
          .setValue(this.plugin.settings.displayNameOverride)
          .onChange((value) => {
            this.plugin.settings.displayNameOverride = value;
            this.scheduleRefresh(false);
          }),
      );

    const tipBox = containerEl.createDiv({ cls: "tv-tip-box" });
    tipBox.createEl("strong", { text: "Pinning tip: " });
    tipBox.appendText(
      "Right-click this vault's icon on the Windows taskbar and select \"Pin to taskbar\". Clicking it later opens this exact vault directly. If you change the icon after pinning, unpin and pin it again so Windows refreshes its shortcut cache.",
    );

    new Setting(containerEl)
      .setName("Reset settings")
      .setDesc("Restore the default auto-generated badge and taskbar preferences for this vault.")
      .addButton((btn) =>
        btn.setButtonText("Reset defaults").onClick(async () => {
          await this.plugin.resetToDefaults();
          this.display();
        }),
      );

    this.renderDiagnostics(containerEl);
  }

  private renderPreviewCard(containerEl: HTMLElement): void {
    const diag = this.plugin.getDiagnostics();
    const card = containerEl.createDiv({ cls: "tv-preview-card" });

    const left = card.createDiv({ cls: "tv-preview-left" });

    const previewUrl =
      this.plugin.settings.iconMode === "obsidian-default"
        ? null
        : this.plugin.getIconPreviewDataUrl();

    const iconTile = left.createEl("button", {
      cls: "tv-icon-tile",
      attr: {
        type: "button",
        title: "Click or drop an image (.ico, .png, .jpg, .webp, .svg) to change icon",
      },
    });

    if (previewUrl) {
      iconTile.createEl("img", {
        cls: "tv-icon-tile-img",
        attr: { src: previewUrl, alt: "Vault taskbar icon preview" },
      });
    } else if (this.plugin.settings.iconMode === "obsidian-default") {
      iconTile.createDiv({ cls: "tv-icon-tile-placeholder", text: "Obsidian" });
    } else {
      iconTile.createDiv({ cls: "tv-icon-tile-placeholder", text: "No icon" });
    }

    iconTile.createDiv({ cls: "tv-icon-tile-overlay", text: "Change" });

    iconTile.addEventListener("click", () => {
      this.plugin.promptAndImportIconFile(() => this.display(), this.containerEl.doc);
    });
    iconTile.addEventListener("dragover", (evt) => {
      evt.preventDefault();
      iconTile.addClass("is-dragover");
    });
    iconTile.addEventListener("dragleave", () => {
      iconTile.removeClass("is-dragover");
    });
    iconTile.addEventListener("drop", (evt) => {
      evt.preventDefault();
      iconTile.removeClass("is-dragover");
      const file = evt.dataTransfer?.files?.[0];
      if (!file) return;
      void this.plugin
        .importIconFile(file)
        .then(() => this.display())
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          new Notice(`Taskbar Vaults: ${msg}`);
        });
    });

    const meta = left.createDiv({ cls: "tv-preview-meta" });
    const titleRow = meta.createDiv({ cls: "tv-preview-title-row" });
    titleRow.createSpan({ cls: "tv-preview-title", text: diag.relaunchDisplayName });

    const status = titleRow.createSpan({ cls: "tv-status" });
    const dot = status.createSpan({ cls: "tv-status-dot" });
    const label = status.createSpan();
    if (!diag.supported) {
      dot.addClass("is-muted");
      label.setText("Windows only");
    } else if (!this.plugin.settings.enabled) {
      dot.addClass("is-muted");
      label.setText("Disabled");
    } else if (diag.lastError) {
      dot.addClass("is-error");
      label.setText("Error");
    } else if (diag.applied) {
      dot.addClass("is-active");
      label.setText(`Active · ${diag.appliedWindowCount} win`);
    } else {
      dot.addClass("is-muted");
      label.setText("Pending");
    }

    meta.createDiv({ cls: "tv-preview-sub", text: diag.appId });

    const actions = card.createDiv({ cls: "tv-preview-actions" });
    const uploadBtn = actions.createEl("button", {
      cls: "mod-cta",
      text: "Upload image",
      attr: { type: "button" },
    });
    uploadBtn.addEventListener("click", () => {
      this.plugin.promptAndImportIconFile(() => this.display(), this.containerEl.doc);
    });

    const reapplyBtn = actions.createEl("button", {
      text: "Re-apply",
      attr: { type: "button" },
    });
    reapplyBtn.addEventListener("click", () => {
      void this.plugin
        .refreshTaskbar({ regenerateIcon: true, notify: true, forceTaskbarRefresh: true })
        .then(() => {
          this.display();
        });
    });
  }

  private renderModeCards(containerEl: HTMLElement): void {
    const grid = containerEl.createDiv({ cls: "tv-mode-grid" });

    for (const opt of MODE_OPTIONS) {
      const btn = grid.createEl("button", {
        cls: "tv-mode-card",
        attr: { type: "button" },
      });
      if (this.plugin.settings.iconMode === opt.mode) {
        btn.addClass("is-selected");
      }

      btn.createDiv({ cls: "tv-mode-card-title", text: opt.title });
      btn.createDiv({ cls: "tv-mode-card-desc", text: opt.desc });

      btn.addEventListener("click", () => {
        if (this.plugin.settings.iconMode === opt.mode) return;
        this.plugin.settings.iconMode = opt.mode;
        void this.plugin.saveSettings().then(async () => {
          await this.plugin.refreshTaskbar({
            regenerateIcon: true,
            notify: false,
            forceTaskbarRefresh: true,
          });
          this.display();
        });
      });
    }
  }

  private renderAutoBadgeSection(containerEl: HTMLElement): void {
    const identity = this.plugin.getVaultIdentity();
    const defaultText = deriveDefaultBadgeText(this.app.vault.getName());
    const defaultColor = deriveDefaultBadgeColor(identity.hash8);
    const currentBg = (this.plugin.settings.badgeBgColor || defaultColor.bg).toLowerCase();

    new Setting(containerEl)
      .setName("Badge text")
      .setDesc("1–2 letters, a CJK character, or a single emoji. Leave empty to derive automatically.")
      .addText((text) =>
        text
          .setPlaceholder(defaultText)
          .setValue(this.plugin.settings.badgeText)
          .onChange((value) => {
            this.plugin.settings.badgeText = value;
            this.scheduleRefresh(true);
          }),
      );

    const colorSetting = new Setting(containerEl)
      .setName("Badge background color")
      .setDesc("Pick a preset swatch or choose any custom color.");

    const swatchRow = colorSetting.controlEl.createDiv({ cls: "tv-swatch-row" });
    for (const preset of BADGE_COLOR_PRESETS) {
      const swatch = swatchRow.createEl("button", {
        cls: "tv-swatch-btn",
        attr: {
          type: "button",
          title: preset.name,
          "aria-label": preset.name,
        },
      });
      swatch.style.backgroundColor = preset.bg;
      if (currentBg === preset.bg.toLowerCase()) {
        swatch.addClass("is-selected");
      }
      swatch.addEventListener("click", () => {
        this.plugin.settings.badgeBgColor = preset.bg;
        this.plugin.settings.badgeFgColor = preset.fg;
        void this.plugin.saveSettings().then(async () => {
          await this.plugin.refreshTaskbar({
            regenerateIcon: true,
            notify: false,
            forceTaskbarRefresh: true,
          });
          this.display();
        });
      });
    }

    colorSetting.addColorPicker((picker) =>
      picker.setValue(currentBg).onChange((value) => {
        this.plugin.settings.badgeBgColor = value;
        this.scheduleRefresh(true);
      }),
    );

    new Setting(containerEl)
      .setName("Badge text color")
      .setDesc("Foreground color for the badge label.")
      .addColorPicker((picker) =>
        picker
          .setValue(this.plugin.settings.badgeFgColor || "#ffffff")
          .onChange((value) => {
            this.plugin.settings.badgeFgColor = value;
            this.scheduleRefresh(true);
          }),
      );

    new Setting(containerEl)
      .setName("Badge shape")
      .setDesc("Choose between a rounded square or circular badge.")
      .addDropdown((dd) =>
        dd
          .addOption("rounded", "Rounded square")
          .addOption("circle", "Circle")
          .setValue(this.plugin.settings.badgeShape)
          .onChange(async (value) => {
            this.plugin.settings.badgeShape = value as BadgeShape;
            await this.plugin.saveSettings();
            await this.plugin.refreshTaskbar({
              regenerateIcon: true,
              notify: false,
              forceTaskbarRefresh: true,
            });
            this.refreshPreviewOnly();
          }),
      );
  }

  private renderCustomImageSection(containerEl: HTMLElement): void {
    const dropzone = containerEl.createDiv({ cls: "tv-dropzone" });
    const hasCustom = this.plugin.hasCustomIconStored();
    const currentFile = this.plugin.settings.customIconSourceName;

    dropzone.createDiv({
      cls: "tv-dropzone-title",
      text: hasCustom && currentFile
        ? `Current icon: ${currentFile}`
        : "Drag & drop an image here, or choose a file",
    });
    dropzone.createDiv({
      cls: "tv-dropzone-sub",
      text: "Supports .ico, .png, .jpg, .webp, and .svg. Saved inside this vault's plugin folder so pinned icons never break.",
    });

    const btnRow = dropzone.createDiv({ cls: "tv-dropzone-actions" });
    const chooseBtn = btnRow.createEl("button", {
      cls: "mod-cta",
      text: hasCustom && currentFile ? "Replace image..." : "Choose image...",
      attr: { type: "button" },
    });
    chooseBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.plugin.promptAndImportIconFile(() => this.display(), this.containerEl.doc);
    });

    if (hasCustom) {
      const removeBtn = btnRow.createEl("button", {
        text: "Remove custom image",
        attr: { type: "button" },
      });
      removeBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        void this.plugin.clearCustomIcon().then(() => {
          this.display();
        });
      });
    }

    dropzone.addEventListener("click", () => {
      this.plugin.promptAndImportIconFile(() => this.display(), this.containerEl.doc);
    });

    dropzone.addEventListener("dragover", (evt) => {
      evt.preventDefault();
      dropzone.addClass("is-dragover");
    });

    dropzone.addEventListener("dragleave", () => {
      dropzone.removeClass("is-dragover");
    });

    dropzone.addEventListener("drop", (evt) => {
      evt.preventDefault();
      dropzone.removeClass("is-dragover");
      const file = evt.dataTransfer?.files?.[0];
      if (!file) return;
      void this.plugin
        .importIconFile(file)
        .then(() => this.display())
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          new Notice(`Taskbar Vaults: ${msg}`);
        });
    });

    const isRasterCustom =
      hasCustom && !this.plugin.settings.customIconSourceName.toLowerCase().endsWith(".ico");

    if (isRasterCustom) {
      new Setting(containerEl)
        .setName("Image framing")
        .setDesc("How non-square images are fitted into the square .ico icon.")
        .addDropdown((dd) =>
          dd
            .addOption("contain", "Fit inside (keep full image)")
            .addOption("cover", "Fill square (crop edges)")
            .setValue(this.plugin.settings.customImageFit)
            .onChange(async (value) => {
              this.plugin.settings.customImageFit = value as ImageFitMode;
              await this.plugin.saveSettings();
              await this.plugin.refreshTaskbar({
                regenerateIcon: true,
                notify: false,
                forceTaskbarRefresh: true,
              });
              this.refreshPreviewOnly();
            }),
        );
    }
  }

  private renderDiagnostics(containerEl: HTMLElement): void {
    const diag = this.plugin.getDiagnostics();
    const details = containerEl.createEl("details", { cls: "tv-diagnostics" });
    details.createEl("summary", { text: "Diagnostics & Win32 properties" });

    const lines = [
      `Plugin Version:   v${diag.pluginVersion}`,
      `Platform:         ${diag.platform} (supported=${diag.supported})`,
      `Applied:          ${diag.applied} (windows=${diag.appliedWindowCount})`,
      `AppUserModelID:   ${diag.appId}`,
      `Display Name:     ${diag.relaunchDisplayName}`,
      `Relaunch Command: ${diag.relaunchCommand}`,
      `Icon Path:        ${diag.iconPath} (exists=${diag.iconExists})`,
      `Last Applied:     ${diag.lastAppliedAt || "never"}`,
      `Last Error:       ${diag.lastError || "none"}`,
    ];
    const report = lines.join("\n");

    details.createEl("pre", { cls: "tv-diagnostics-pre", text: report });

    const copyBtn = details.createEl("button", { text: "Copy diagnostics" });
    copyBtn.addEventListener("click", () => {
      void navigator.clipboard.writeText(report).then(() => {
        new Notice("Diagnostics copied to clipboard.");
      });
    });
  }
}
