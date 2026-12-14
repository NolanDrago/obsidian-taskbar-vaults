import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import { normalizeHueRotate } from "./icon-codec.ts";
import {
  deriveDefaultBadgeColor,
  deriveDefaultBadgeText,
  formatDiagnosticsReport,
} from "./identity.ts";
import type TaskbarVaultsPlugin from "./main.ts";
import {
  BADGE_COLOR_PRESETS,
  type BadgeShape,
  type IconMode,
  type ImageFitMode,
  type LanguageSetting,
  type ObsidianOverlayMode,
} from "./types.ts";
import { isWindowsPlatform } from "./win-taskbar.ts";

interface ModeCardOption {
  mode: IconMode;
  title: string;
  desc: string;
}

export class TaskbarVaultsSettingTab extends PluginSettingTab {
  plugin: TaskbarVaultsPlugin;
  private debounceTimer: number | null = null;
  private pendingRegenerate = false;

  constructor(app: App, plugin: TaskbarVaultsPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  hide(): void {
    if (this.debounceTimer !== null) {
      void this.flushPendingRefresh(false);
    }
  }

  private cancelPendingDebounce(): boolean {
    const hadPending = this.debounceTimer !== null;
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    const regen = this.pendingRegenerate;
    this.pendingRegenerate = false;
    return hadPending && regen;
  }

  private async flushPendingRefresh(updatePreview: boolean = true): Promise<void> {
    if (this.debounceTimer === null) return;
    window.clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    const regenerateIcon = this.pendingRegenerate;
    this.pendingRegenerate = false;

    await this.plugin.saveSettings();
    await this.plugin.refreshTaskbar({
      regenerateIcon,
      notify: false,
      forceTaskbarRefresh: true,
    });
    if (updatePreview) {
      this.refreshPreviewOnly();
    }
  }

  private scheduleRefresh(regenerateIcon: boolean): void {
    this.pendingRegenerate = this.pendingRegenerate || regenerateIcon;
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      void this.flushPendingRefresh(true);
    }, 240);
  }

  private refreshPreviewOnly(): void {
    const previewContainer = this.containerEl.querySelector<HTMLElement>(".tv-preview-slot");
    if (previewContainer) {
      previewContainer.empty();
      this.renderPreviewCard(previewContainer);
    }
    const diagPre = this.containerEl.querySelector<HTMLElement>(".tv-diagnostics-pre");
    if (diagPre) {
      diagPre.setText(formatDiagnosticsReport(this.plugin.getDiagnostics()));
    }
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    this.plugin.registerAuxiliaryWindow(containerEl.win);

    const t = this.plugin.t();

    const header = containerEl.createDiv({ cls: "tv-header" });
    const headerLeft = header.createDiv({ cls: "tv-header-left" });
    const pluginVersion = this.plugin.getPluginVersion();
    const minAppVersion = this.plugin.getMinAppVersion();
    headerLeft.createDiv({ cls: "tv-header-title", text: this.plugin.manifest.name });
    headerLeft.createSpan({
      cls: "tv-version-badge",
      text: `v${pluginVersion}`,
      attr: { title: t.versionTooltip(pluginVersion, minAppVersion) },
    });

    const langSelect = header.createEl("select", {
      cls: "dropdown tv-lang-select",
      attr: { "aria-label": t.languageAriaLabel },
    });
    const langOptions: Array<{ value: LanguageSetting; label: string }> = [
      { value: "auto", label: t.languageAuto },
      { value: "en", label: t.languageEn },
      { value: "zh-Hans", label: t.languageZhHans },
      { value: "zh-Hant", label: t.languageZhHant },
    ];
    for (const opt of langOptions) {
      langSelect.createEl("option", { value: opt.value, text: opt.label });
    }
    langSelect.value = this.plugin.settings.language;
    langSelect.addEventListener("change", () => {
      this.plugin.settings.language = langSelect.value as LanguageSetting;
      void this.plugin.saveSettings().then(() => {
        this.display();
      });
    });

    if (!isWindowsPlatform()) {
      const banner = containerEl.createDiv({ cls: "tv-platform-banner" });
      banner.createEl("strong", { text: t.platformBannerTitle });
      banner.appendText(t.platformBannerBody(process.platform));
    }

    const previewSlot = containerEl.createDiv({ cls: "tv-preview-slot" });
    this.renderPreviewCard(previewSlot);

    new Setting(containerEl)
      .setName(t.enableName)
      .setDesc(t.enableDesc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enabled).onChange(async (value) => {
          this.plugin.settings.enabled = value;
          await this.plugin.saveSettings();
          await this.plugin.refreshTaskbar({ regenerateIcon: false, notify: false });
          this.display();
        }),
      );

    new Setting(containerEl)
      .setName(t.popoutsName)
      .setDesc(t.popoutsDesc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.applyToPopouts).onChange(async (value) => {
          this.plugin.settings.applyToPopouts = value;
          await this.plugin.saveSettings();
          await this.plugin.refreshTaskbar({ regenerateIcon: false, notify: false });
          this.refreshPreviewOnly();
        }),
      );

    new Setting(containerEl).setName(t.sectionIconHeading).setHeading();
    this.renderModeCards(containerEl);

    if (this.plugin.settings.iconMode === "auto-badge") {
      this.renderAutoBadgeSection(containerEl);
    } else if (this.plugin.settings.iconMode === "custom-image") {
      this.renderCustomImageSection(containerEl);
    } else if (this.plugin.settings.iconMode === "obsidian-default") {
      this.renderObsidianDefaultSection(containerEl);
    }

    new Setting(containerEl).setName(t.sectionLabelHeading).setHeading();

    new Setting(containerEl)
      .setName(t.displayNameName)
      .setDesc(t.displayNameDesc)
      .addText((text) => {
        text
          .setPlaceholder(this.app.vault.getName())
          .setValue(this.plugin.settings.displayNameOverride)
          .onChange((value) => {
            this.plugin.settings.displayNameOverride = value;
            this.scheduleRefresh(false);
          });
        text.inputEl.addEventListener("blur", () => {
          void this.flushPendingRefresh(true);
        });
        text.inputEl.addEventListener("keydown", (evt) => {
          if (evt.key === "Enter") {
            void this.flushPendingRefresh(true);
          }
        });
      });

    const tipBox = containerEl.createDiv({ cls: "tv-tip-box" });
    tipBox.createEl("strong", { text: t.pinningTipTitle });
    tipBox.appendText(t.pinningTipBody);

    new Setting(containerEl)
      .setName(t.resetCacheName)
      .setDesc(t.resetCacheDesc)
      .addButton((btn) =>
        btn.setButtonText(t.btnResetCache).onClick(async () => {
          this.cancelPendingDebounce();
          await this.plugin.resetTaskbarIconCache(true);
          this.display();
        }),
      );

    new Setting(containerEl)
      .setName(t.resetName)
      .setDesc(t.resetDesc)
      .addButton((btn) =>
        btn.setButtonText(t.btnResetDefaults).onClick(async () => {
          this.cancelPendingDebounce();
          await this.plugin.resetToDefaults();
          this.display();
        }),
      );

    this.renderDiagnostics(containerEl);
  }

  private renderPreviewCard(containerEl: HTMLElement): void {
    const t = this.plugin.t();
    const identity = this.plugin.getVaultIdentity();
    const diag = this.plugin.getDiagnostics();
    const card = containerEl.createDiv({ cls: "tv-preview-card" });

    const left = card.createDiv({ cls: "tv-preview-left" });

    const pureDefault = this.plugin.usesPureObsidianIcon();
    const previewUrl = pureDefault ? null : this.plugin.getIconPreviewDataUrl();

    const iconTile = left.createEl("button", {
      cls: "tv-icon-tile",
      attr: {
        type: "button",
        title: t.iconTileTooltip,
      },
    });

    if (previewUrl) {
      iconTile.createEl("img", {
        cls: "tv-icon-tile-img",
        attr: { src: previewUrl, alt: "Vault taskbar icon preview" },
      });
    } else if (pureDefault) {
      const placeholder = iconTile.createDiv({
        cls: "tv-icon-tile-placeholder",
        text: t.iconPlaceholderObsidian,
      });
      void this.plugin.getDefaultObsidianIconPreviewDataUrl().then((url) => {
        if (!url || !iconTile.isConnected) return;
        placeholder.remove();
        iconTile.insertBefore(
          iconTile.doc.createElement("img"),
          iconTile.firstChild,
        );
        const img = iconTile.querySelector("img");
        if (img) {
          img.className = "tv-icon-tile-img";
          img.src = url;
          img.alt = "Obsidian default icon preview";
        }
      });
    } else {
      iconTile.createDiv({ cls: "tv-icon-tile-placeholder", text: t.iconPlaceholderNone });
    }

    iconTile.createDiv({ cls: "tv-icon-tile-overlay", text: t.iconTileChange });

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
          new Notice(this.plugin.t().noticeError(msg));
        });
    });

    const meta = left.createDiv({ cls: "tv-preview-meta" });
    const titleRow = meta.createDiv({ cls: "tv-preview-title-row" });
    titleRow.createSpan({ cls: "tv-preview-title", text: identity.relaunchDisplayName });

    const status = titleRow.createSpan({ cls: "tv-status" });
    const dot = status.createSpan({ cls: "tv-status-dot" });
    const label = status.createSpan();
    if (!diag.supported) {
      dot.addClass("is-muted");
      label.setText(t.statusWindowsOnly);
    } else if (!this.plugin.settings.enabled) {
      dot.addClass("is-muted");
      label.setText(t.statusDisabled);
    } else if (diag.lastError) {
      dot.addClass("is-error");
      label.setText(t.statusError);
    } else if (diag.applied) {
      dot.addClass("is-active");
      label.setText(t.statusActive(diag.appliedWindowCount));
    } else {
      dot.addClass("is-muted");
      label.setText(t.statusPending);
    }

    meta.createDiv({ cls: "tv-preview-sub", text: identity.appId });

    const actions = card.createDiv({ cls: "tv-preview-actions" });
    const reapplyBtn = actions.createEl("button", {
      text: t.btnReapply,
      attr: { type: "button" },
    });
    reapplyBtn.addEventListener("click", () => {
      this.cancelPendingDebounce();
      void this.plugin
        .saveSettings()
        .then(() =>
          this.plugin.refreshTaskbar({
            regenerateIcon: true,
            notify: true,
            forceTaskbarRefresh: true,
            trigger: "btn-reapply",
          }),
        )
        .then(() => {
          this.display();
        });
    });
  }

  private renderObsidianDefaultSection(containerEl: HTMLElement): void {
    const t = this.plugin.t();

    const committedHue = normalizeHueRotate(this.plugin.settings.obsidianHueRotate);
    const hueSetting = new Setting(containerEl)
      .setClass("tv-hue-setting")
      .setName(t.obsidianHueName)
      .setDesc(t.obsidianHueDesc);

    const hueWrap = hueSetting.controlEl.createDiv({ cls: "tv-hue-control" });
    const slider = hueWrap.createEl("input", {
      cls: "tv-hue-slider",
      attr: {
        type: "range",
        min: "0",
        max: "359",
        step: "1",
        value: String(committedHue),
        "aria-label": t.obsidianHueName,
      },
    });
    const valueEl = hueWrap.createSpan({
      cls: "tv-hue-value",
      text: `${committedHue}°`,
    });
    const resetHueBtn = hueWrap.createEl("button", {
      cls: "tv-hue-reset-btn",
      text: t.obsidianHueReset,
      attr: { type: "button" },
    });
    resetHueBtn.disabled = committedHue === 0;

    let baseCommittedHue = committedHue;

    const applyLiveHuePreview = (nextHue: number) => {
      valueEl.setText(`${nextHue}°`);
      resetHueBtn.disabled = nextHue === 0;
      if (this.plugin.settings.obsidianOverlay === "none") {
        const previewImg = this.containerEl.querySelector<HTMLImageElement>(
          ".tv-preview-slot .tv-icon-tile-img",
        );
        if (previewImg) {
          const delta = (nextHue - baseCommittedHue + 360) % 360;
          previewImg.style.filter = delta === 0 ? "" : `hue-rotate(${delta}deg)`;
        }
      }
    };

    const commitHue = async (nextHue: number) => {
      const normalized = normalizeHueRotate(nextHue);
      this.plugin.settings.obsidianHueRotate = normalized;
      baseCommittedHue = normalized;
      slider.value = String(normalized);
      valueEl.setText(`${normalized}°`);
      resetHueBtn.disabled = normalized === 0;
      await this.plugin.saveSettings();
      await this.plugin.refreshTaskbar({
        regenerateIcon: true,
        notify: false,
        forceTaskbarRefresh: true,
        trigger: "hue-shift",
      });
      this.refreshPreviewOnly();
    };

    slider.addEventListener("input", () => {
      applyLiveHuePreview(Number(slider.value));
    });
    slider.addEventListener("change", () => {
      void commitHue(Number(slider.value));
    });
    resetHueBtn.addEventListener("click", () => {
      void commitHue(0);
    });

    const setting = new Setting(containerEl)
      .setName(t.obsidianOverlayName)
      .setDesc(t.obsidianOverlayDesc);

    const group = setting.controlEl.createDiv({ cls: "tv-segmented" });
    const options: Array<{ value: ObsidianOverlayMode; label: string }> = [
      { value: "none", label: t.overlayNone },
      { value: "custom-image", label: t.overlayCustomImage },
      { value: "auto-badge", label: t.overlayAutoBadge },
    ];

    for (const opt of options) {
      const btn = group.createEl("button", {
        cls: "tv-segmented-btn",
        text: opt.label,
        attr: {
          type: "button",
          "aria-pressed": String(this.plugin.settings.obsidianOverlay === opt.value),
        },
      });
      if (this.plugin.settings.obsidianOverlay === opt.value) {
        btn.addClass("is-selected");
      }
      btn.addEventListener("click", () => {
        if (this.plugin.settings.obsidianOverlay === opt.value) return;
        this.plugin.settings.obsidianOverlay = opt.value;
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

    if (this.plugin.settings.obsidianOverlay === "custom-image") {
      this.renderCustomImageSection(containerEl);
    } else if (this.plugin.settings.obsidianOverlay === "auto-badge") {
      this.renderAutoBadgeSection(containerEl);
    }
  }

  private renderModeCards(containerEl: HTMLElement): void {
    const t = this.plugin.t();
    const modeOptions: readonly ModeCardOption[] = [
      { mode: "auto-badge", title: t.modeAutoTitle, desc: t.modeAutoDesc },
      { mode: "custom-image", title: t.modeCustomTitle, desc: t.modeCustomDesc },
      { mode: "obsidian-default", title: t.modeDefaultTitle, desc: t.modeDefaultDesc },
    ];

    const grid = containerEl.createDiv({ cls: "tv-mode-grid" });

    for (const opt of modeOptions) {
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
    const t = this.plugin.t();
    const identity = this.plugin.getVaultIdentity();
    const defaultText = deriveDefaultBadgeText(this.app.vault.getName());
    const defaultColor = deriveDefaultBadgeColor(identity.hash8);
    const currentBg = (this.plugin.settings.badgeBgColor || defaultColor.bg).toLowerCase();

    new Setting(containerEl)
      .setName(t.badgeTextName)
      .setDesc(t.badgeTextDesc)
      .addText((text) => {
        text
          .setPlaceholder(defaultText)
          .setValue(this.plugin.settings.badgeText)
          .onChange((value) => {
            this.plugin.settings.badgeText = value;
            this.scheduleRefresh(true);
          });
        text.inputEl.addEventListener("blur", () => {
          void this.flushPendingRefresh(true);
        });
        text.inputEl.addEventListener("keydown", (evt) => {
          if (evt.key === "Enter") {
            void this.flushPendingRefresh(true);
          }
        });
      });

    const colorSetting = new Setting(containerEl)
      .setName(t.badgeBgName)
      .setDesc(t.badgeBgDesc);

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
      .setName(t.badgeFgName)
      .setDesc(t.badgeFgDesc)
      .addColorPicker((picker) =>
        picker
          .setValue(this.plugin.settings.badgeFgColor || "#ffffff")
          .onChange((value) => {
            this.plugin.settings.badgeFgColor = value;
            this.scheduleRefresh(true);
          }),
      );

    new Setting(containerEl)
      .setName(t.badgeShapeName)
      .setDesc(t.badgeShapeDesc)
      .addDropdown((dd) =>
        dd
          .addOption("rounded", t.shapeRounded)
          .addOption("circle", t.shapeCircle)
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
    const t = this.plugin.t();
    const dropzone = containerEl.createDiv({ cls: "tv-dropzone" });
    const hasCustom = this.plugin.hasCustomIconStored();
    const currentFile = this.plugin.settings.customIconSourceName;

    dropzone.createDiv({
      cls: "tv-dropzone-title",
      text: hasCustom && currentFile ? t.dropzoneCurrent(currentFile) : t.dropzoneEmpty,
    });
    dropzone.createDiv({
      cls: "tv-dropzone-sub",
      text: t.dropzoneSub,
    });

    const btnRow = dropzone.createDiv({ cls: "tv-dropzone-actions" });
    const chooseBtn = btnRow.createEl("button", {
      cls: "mod-cta",
      text: hasCustom && currentFile ? t.btnReplaceImage : t.btnChooseImage,
      attr: { type: "button" },
    });
    chooseBtn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      this.plugin.promptAndImportIconFile(() => this.display(), this.containerEl.doc);
    });

    if (hasCustom) {
      const removeBtn = btnRow.createEl("button", {
        text: t.btnRemoveCustom,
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
          new Notice(this.plugin.t().noticeError(msg));
        });
    });

    const isRasterCustom =
      hasCustom && !this.plugin.settings.customIconSourceName.toLowerCase().endsWith(".ico");

    if (isRasterCustom) {
      new Setting(containerEl)
        .setName(t.imageFitName)
        .setDesc(t.imageFitDesc)
        .addDropdown((dd) =>
          dd
            .addOption("contain", t.fitContain)
            .addOption("cover", t.fitCover)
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
    const t = this.plugin.t();
    const diag = this.plugin.getDiagnostics();
    const details = containerEl.createEl("details", { cls: "tv-diagnostics" });
    details.createEl("summary", { text: t.diagSummary });

    details.createDiv({ cls: "tv-diagnostics-note", text: t.diagPrivacyNote });

    const report = formatDiagnosticsReport(diag);
    const preEl = details.createEl("pre", { cls: "tv-diagnostics-pre", text: report });

    const actionsRow = details.createDiv({ cls: "tv-diagnostics-actions" });
    const copyBtn = actionsRow.createEl("button", {
      cls: "mod-cta",
      text: t.btnCopyDiag,
      attr: { type: "button" },
    });

    const refreshReportText = () => {
      if (!preEl.isConnected) return;
      preEl.setText(formatDiagnosticsReport(this.plugin.getDiagnostics()));
    };

    let probeBtn: HTMLButtonElement | null = null;
    if (isWindowsPlatform()) {
      probeBtn = actionsRow.createEl("button", {
        text: t.btnRunDeepProbe,
        attr: { type: "button" },
      });

      const triggerDeepProbe = async (force: boolean, notify: boolean): Promise<void> => {
        if (probeBtn) {
          probeBtn.disabled = true;
          probeBtn.setText(t.btnRunningDeepProbe);
        }
        try {
          await this.plugin.runDeepProbe(force);
          refreshReportText();
          if (notify) {
            new Notice(this.plugin.t().noticeDeepProbeDone);
          }
        } finally {
          if (probeBtn && probeBtn.isConnected) {
            probeBtn.disabled = false;
            probeBtn.setText(this.plugin.t().btnRunDeepProbe);
          }
        }
      };

      probeBtn.addEventListener("click", () => {
        void triggerDeepProbe(true, true);
      });

      // Automatically run the read-only Windows probe once when the user expands Diagnostics
      details.addEventListener("toggle", () => {
        if (details.open && !this.plugin.hasDeepProbeResult()) {
          void triggerDeepProbe(false, false);
        }
      });
    }

    copyBtn.addEventListener("click", () => {
      void (async () => {
        copyBtn.disabled = true;
        copyBtn.setText(t.btnCopyingDiag);
        try {
          if (isWindowsPlatform() && !this.plugin.hasDeepProbeResult()) {
            if (probeBtn) {
              probeBtn.disabled = true;
              probeBtn.setText(t.btnRunningDeepProbe);
            }
            await this.plugin.runDeepProbe(false);
          }
          const latest = formatDiagnosticsReport(this.plugin.getDiagnostics());
          if (preEl.isConnected) {
            preEl.setText(latest);
          }
          await navigator.clipboard.writeText(latest);
          new Notice(this.plugin.t().noticeDiagCopied);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          new Notice(this.plugin.t().noticeError(msg));
        } finally {
          if (copyBtn.isConnected) {
            copyBtn.disabled = false;
            copyBtn.setText(this.plugin.t().btnCopyDiag);
          }
          if (probeBtn && probeBtn.isConnected) {
            probeBtn.disabled = false;
            probeBtn.setText(this.plugin.t().btnRunDeepProbe);
          }
        }
      })();
    });
  }
}
