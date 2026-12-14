import { EditorView } from '@codemirror/view';
import { debounce, Events, MarkdownView, Notice, Plugin } from 'obsidian';
import { checkForRelease } from 'obsidian-update-notice';
import { LinkRenderer } from './linkRenderer';
import { ExtremeWikilinksSettingTab } from './SettingsTab';
import { createLivePreviewExtension, invalidateRendersEffect } from './livePreviewExtension';
import { createTemplate, DEFAULT_SETTINGS, normalizeSettings, type ExtremeWikilinksSettings } from './settings';
import { CODE_BLOCK_LANGUAGE, processCodeBlock, SETTINGS_CHANGED, type CodeBlockHost, type SaveTemplateResult } from './codeBlock';
import { logger } from './logger';

export default class ExtremeWikilinksPlugin extends Plugin {
  settings: ExtremeWikilinksSettings = DEFAULT_SETTINGS;
  private linkRenderer: LinkRenderer | null = null;
  private settingTab: ExtremeWikilinksSettingTab | null = null;
  private pendingWrite: Promise<unknown> = Promise.resolve();
  private readonly events = new Events();

  private readonly changedPaths = new Set<string>();
  private refreshTimer?: number;

  private readonly debouncedSave = debounce(() => void this.saveSettings(), 400, true);

  async onload(): Promise<void> {
    await this.loadSettings();

    this.linkRenderer = new LinkRenderer(this.app, () => this.settings);
    this.registerMarkdownPostProcessor(async (element, context) => {
      await this.linkRenderer?.process(element, context);
    });
    this.registerEditorExtension(createLivePreviewExtension(this.app, () => this.settings));
    const codeBlockHost: CodeBlockHost = {
      app: this.app,
      getSettings: () => this.settings,
      events: this.events,
      saveTemplate: (name, body) => this.saveTemplate(name, body),
    };

    this.registerMarkdownCodeBlockProcessor(CODE_BLOCK_LANGUAGE, (source, element, context) => {
      processCodeBlock(codeBlockHost, source, element, context);
    });
    this.registerEvent(this.app.metadataCache.on('changed', (file) => {
      this.changedPaths.add(file.path);
      if (this.refreshTimer !== undefined) return;
      this.refreshTimer = window.setTimeout(() => {
        this.refreshTimer = undefined;
        const paths = new Set(this.changedPaths);

        this.changedPaths.clear();
        this.refreshOpenMarkdownViews(paths);
      }, 50);
    }));

    this.addCommand({
      id: 'copy-debug-log',
      name: 'Copy debug log to clipboard',
      callback: async () => {
        try {
          const entryCount = await logger.copyToClipboard();

          new Notice(`Extreme wikilinks: Debug log copied (${entryCount} entries)`, 3000);
        }
        catch (error) {
          logger.scope('DebugLog').error('Failed to copy debug log', error);
          new Notice('Extreme wikilinks: Failed to copy debug log', 5000);
        }
      },
    });

    this.settingTab = new ExtremeWikilinksSettingTab(this);
    this.addSettingTab(this.settingTab);

    void checkForRelease(this, {
      settings: () => this.settings,
      onError: error => logger.debug('Could not check for an Extreme Wikilinks release', error),
    });
  }

  onunload(): void {
    if (this.refreshTimer !== undefined) window.clearTimeout(this.refreshTimer);
    this.changedPaths.clear();
    this.linkRenderer?.dispose();
    this.linkRenderer = null;
    this.debouncedSave.run();
  }

  async onExternalSettingsChange(): Promise<void> {
    this.debouncedSave.cancel();
    const incoming = await this.readSettings();

    if (JSON.stringify(incoming) === JSON.stringify(this.settings)) {
      return;
    }

    this.settings = incoming;
    this.settingTab?.refresh();
    this.refreshOpenMarkdownViews();
    this.events.trigger(SETTINGS_CHANGED);
  }

  async loadSettings(): Promise<void> {
    this.settings = await this.readSettings();
  }

  saveSettingsSoon(): void {
    this.debouncedSave();
  }

  flushPendingSave(): void {
    this.debouncedSave.run();
  }

  async saveSettings(): Promise<void> {
    this.debouncedSave.cancel();
    this.pendingWrite = this.pendingWrite
      .catch(() => undefined)
      .then(() => this.saveData(this.settings));
    await this.pendingWrite;
    this.refreshOpenMarkdownViews();
    this.events.trigger(SETTINGS_CHANGED);
  }

  async saveTemplate(name: string, body: string): Promise<SaveTemplateResult> {
    const named = this.settings.templates.filter(template => template.id.trim() === name);

    if (named.length > 1) {
      throw new Error(`${named.length} templates are named "${name}"`);
    }

    if (named.length === 1) {
      named[0].body = body;
    } else {
      this.settings.templates.push(createTemplate({ id: name, body }));
    }

    this.settingTab?.refresh();
    await this.saveSettings();

    return named.length === 1 ? 'updated' : 'created';
  }

  private async readSettings(): Promise<ExtremeWikilinksSettings> {
    const savedData: unknown = await this.loadData();

    return normalizeSettings(savedData);
  }

  private refreshOpenMarkdownViews(paths?: ReadonlySet<string>): void {
    if (!this.linkRenderer) return;
    void this.linkRenderer.refresh(paths).catch((error: unknown) => logger.warn('Reading view link refresh failed', error));

    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view;

      if (!(view instanceof MarkdownView) || view.getMode() === 'preview') continue;
      const sourcePath = view.file?.path;

      if (paths) {
        if (!sourcePath) continue;
        const targets = this.app.metadataCache.resolvedLinks[sourcePath] ?? {};

        if (!paths.has(sourcePath) && !Object.keys(targets).some(path => paths.has(path))) continue;
      }
      refreshLivePreviewDecorations(view);
    }
  }
}

function refreshLivePreviewDecorations(view: MarkdownView): void {
  const editor = view.editor;
  if ('cm' in editor && editor.cm instanceof EditorView) {
    editor.cm.dispatch({ effects: invalidateRendersEffect.of() });
  }
}
