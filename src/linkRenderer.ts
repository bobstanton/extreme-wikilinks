import { App, Component, MarkdownPostProcessorContext, MarkdownRenderChild, type MarkdownSectionInformation } from 'obsidian';
import type { ExtremeWikilinksSettings } from './settings';
import { applyTemplateName, renderTemplateMarkdown } from './templateOutputRenderer';
import { recordTemplateFailure } from './logger';
import { BLOCK_CLASS } from './codeBlock';
import { createRenderCaches, createWikilinkRenderRequest, getRenderedParts, getWikilinkRenderMatch, parseWikilinkTarget, resolveExplicitTargetFile } from './wikilinkRender';
import { createExcludeMatcher, isPathExcluded } from './wikilinkCore';
import { messageOf } from './errors';
import { findLinkDirectives, normalizeLinkDestination, type WikilinkDirective } from './wikilinkDirective';

const ORIGINAL_DESTINATION_ATTRIBUTE = 'data-extreme-wikilinks-original-destination';

interface ReadingLink {
  original: HTMLElement;
  current: HTMLElement;
  destination: string;
  targetPath?: string;
  unresolved?: boolean;
  directive?: WikilinkDirective;
  revision: number;
  output?: Component;
  signature?: string;
}

interface ReadingSection {
  context: MarkdownPostProcessorContext;
  owner: MarkdownRenderChild;
  links: ReadingLink[];
  line: number;
}

export class LinkRenderer {
  private readonly getExcludeRegexps = createExcludeMatcher();
  private readonly sections = new Map<HTMLElement, ReadingSection>();

  constructor(private readonly app: App, private readonly getSettings: () => ExtremeWikilinksSettings) {}

  async process(root: HTMLElement, context: MarkdownPostProcessorContext): Promise<void> {
    if (root.closest(`.extreme-wikilinks-link, .${BLOCK_CLASS}`)) return;
    const embed = root.closest('.internal-embed');
    const previous = this.sections.get(root);
    const existing = new Map(previous?.links.map(link => [link.current, link]));
    const links = Array.from(root.querySelectorAll<HTMLElement>(`a.internal-link, [${ORIGINAL_DESTINATION_ATTRIBUTE}]`))
      .filter(link => {
        const wrapper = link.closest('.extreme-wikilinks-link');

        return (!wrapper || existing.has(link)) && link.closest('.internal-embed') === embed && !link.closest(`.${BLOCK_CLASS}`);
      })
      .map(link => existing.get(link) ?? {
        original: link, current: link, destination: getRenderedLinkDestination(link), revision: 0,
      });

    if (!links.length) {
      previous?.owner.unload();
      return;
    }
    const info = context.getSectionInfo(root);

    if (!info) return;
    const owner = previous?.owner ?? new MarkdownRenderChild(root);
    const section = { context, owner, links, line: 0 };

    this.sections.set(root, section);
    if (!previous) {
      owner.register(() => this.sections.delete(root));
      context.addChild(owner);
    } else {
      for (const link of previous.links) {
        if (link.output && !root.contains(link.current)) owner.removeChild(link.output);
      }
    }
    await this.updateSection(section, undefined, info);
  }

  async refresh(paths?: ReadonlySet<string>): Promise<void> {
    await Promise.all(Array.from(this.sections.values(), section => this.updateSection(section, paths)));
  }

  dispose(): void {
    for (const section of this.sections.values()) {
      for (const link of section.links) this.restore(section, link);
      section.owner.unload();
    }
    this.sections.clear();
  }

  private async updateSection(section: ReadingSection, paths?: ReadonlySet<string>, initialInfo?: MarkdownSectionInformation): Promise<void> {
    const { owner, context, links } = section;
    const root = owner.containerEl;
    const sourcePath = context.sourcePath;
    const sourceChanged = !paths || paths.has(sourcePath);
    const affected = sourceChanged ? links : links.filter(link => link.unresolved || (link.targetPath && paths.has(link.targetPath)));

    if (!affected.length) return;
    if (sourceChanged) {
      const info = initialInfo ?? context.getSectionInfo(root);

      if (!info) return;
      section.line = info.lineStart;
      const source = resolveExplicitTargetFile(this.app, sourcePath);
      const cache = source ? this.app.metadataCache.getFileCache(source) : null;
      const directives = findLinkDirectives(links.map(link => link.destination), info, cache?.links ?? [], cache?.sections ?? []);

      links.forEach((link, index) => { link.directive = directives.get(index); });
    }

    const settings = this.getSettings();
    const exclude = this.getExcludeRegexps(settings);
    const excluded = isPathExcluded(sourcePath, exclude.source);
    const caches = createRenderCaches();

    await Promise.all(affected.map(async link => {
      const revision = ++link.revision;
      const current = () => link.revision === revision && this.sections.get(root) === section && root.contains(link.current);
      const destination = link.destination;
      const request = createWikilinkRenderRequest(sourcePath, destination, getRenderedLinkDisplayText(link.original, destination),
        { sourceLine: section.line, directive: link.directive });
      const match = excluded ? null : getWikilinkRenderMatch(this.app, settings, request, caches, exclude);

      const target = caches.targetFiles.get(destination);

      link.targetPath = target?.path;
      link.unresolved = !excluded && link.directive?.kind !== 'skip' && target === null;
      if (!match) {
        this.restore(section, link);
        return;
      }

      let child: Component | undefined;

      try {
        const parts = await getRenderedParts(this.app, match, caches.renderedParts);

        if (!current()) return;
        if (!parts.markdown) {
          this.restore(section, link);
          return;
        }
        const signature = JSON.stringify([match.template.id, parts.markdown]);

        if (signature === link.signature) return;
        const wrapper = createSpan({ cls: 'extreme-wikilinks-link' });

        wrapper.setAttribute(ORIGINAL_DESTINATION_ATTRIBUTE, destination);
        applyTemplateName(wrapper, match.template.id);
        child = owner.addChild(new Component());
        await renderTemplateMarkdown(this.app, wrapper, parts, sourcePath, child);
        if (!current()) return;
        link.current.replaceWith(wrapper);
        if (link.output) owner.removeChild(link.output);
        link.current = wrapper;
        link.output = child;
        link.signature = signature;
        child = undefined;
      } catch (error) {
        if (!current()) return;
        this.restore(section, link);
        recordTemplateFailure({ sourcePath, wikilink: match.originalWikilink, template: match.template.body, message: messageOf(error) });
      } finally {
        if (child) owner.removeChild(child);
      }
    }));
  }

  private restore(section: ReadingSection, link: ReadingLink): void {
    if (!link.output) return;
    section.owner.removeChild(link.output);
    link.current.replaceWith(link.original);
    link.current = link.original;
    link.output = undefined;
    link.signature = undefined;
  }
}

function getRenderedLinkDestination(link: HTMLElement): string {
  const linkText = link.getAttribute('data-href') ?? link.getAttribute('href') ?? '';

  return normalizeLinkDestination(linkText);
}

function getRenderedLinkDisplayText(link: HTMLElement, destination: string): string | null {
  const text = link.textContent?.trim() ?? '';
  const { target, linkDisplayText } = parseWikilinkTarget(destination);

  if (linkDisplayText) return linkDisplayText;
  if (!text || text === target || text === target.split('/').pop()?.replace(/\.md$/, '')) return null;

  return text;
}
