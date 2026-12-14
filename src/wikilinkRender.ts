import { App, TFile, parseFrontMatterEntry, parseLinktext } from 'obsidian';
import { formatOriginalWikilink, isPathExcluded, serializeKey, type ExcludeRegexps } from './wikilinkCore';
import type { ExtremeWikilinksSettings, LinkTemplate } from './settings';
import { chooseTemplate } from './templateMatcher';
import { renderTemplate, templateRenderKey, type RenderedTemplateParts } from './templateEngine';
import type { TemplateContext } from './templateContext';
import { parseWikilinkDirective, type WikilinkDirective, type WikilinkDirectiveRange } from './wikilinkDirective';

export interface WikilinkRenderMatch {
  readonly rawTarget: string;
  readonly linkDisplayText: string | null;
  readonly originalWikilink: string;
  readonly template: LinkTemplate;
  readonly templateContext: TemplateContext;
  readonly sourceHeading: string;
  readonly sourcePath: string;
  readonly targetFile: TFile;
  readonly targetPath: string;
  readonly renderKey: string;
}

export interface WikilinkRenderRequest {
  readonly rawTarget: string;
  readonly linkDisplayText: string | null;
  readonly sourcePath: string;
  readonly sourceLine?: number;
  readonly sourceHeading?: string;
  readonly directive?: WikilinkDirective;
}

export interface WikilinkRenderCaches {
  readonly targetFiles: Map<string, TFile | null>;
  readonly renderMatches: Map<string, WikilinkRenderMatch | null>;
  readonly renderedParts: Map<string, Promise<RenderedTemplateParts>>;
}

export interface WikilinkToken {
  readonly from: number;
  readonly to: number;
  readonly rawTarget: string;
  readonly linkDisplayText: string | null;
  readonly marker?: WikilinkDirectiveRange;
}

export function createRenderCaches(): WikilinkRenderCaches {
  return {
    targetFiles: new Map(),
    renderMatches: new Map(),
    renderedParts: new Map(),
  };
}

export function createWikilinkRenderRequest(sourcePath: string, rawTarget: string, linkDisplayText: string | null, source: { sourceLine?: number; sourceHeading?: string; directive?: WikilinkDirective } = {}): WikilinkRenderRequest {
  return {
    rawTarget,
    linkDisplayText,
    sourcePath,
    sourceLine: source.sourceLine,
    sourceHeading: source.sourceHeading,
    directive: source.directive,
  };
}

export function getOrCompute<K, V extends object | null>(cache: Map<K, V>, key: K, compute: () => V): V {
  const cached = cache.get(key);

  if (cached !== undefined) return cached;
  const value = compute();

  cache.set(key, value);

  return value;
}

function renderKey(...parts: string[]): string {
  return serializeKey(parts);
}

export function resolveTargetFile(app: App, target: string, sourcePath: string): TFile | null {
  const cleanTarget = parseLinktext(target).path.trim();

  if (!cleanTarget) return null;

  return app.metadataCache.getFirstLinkpathDest(cleanTarget, sourcePath);
}

export function resolveExplicitTargetFile(app: App, path: string): TFile | null {
  const file = app.vault.getAbstractFileByPath(path);

  return file instanceof TFile ? file : null;
}

export function getWikilinkRenderMatch(app: App, settings: ExtremeWikilinksSettings, request: WikilinkRenderRequest, caches: WikilinkRenderCaches, excludeRegexps: ExcludeRegexps): WikilinkRenderMatch | null {
  if (request.directive?.kind === 'skip') return null;
  const targetFile = getOrCompute(caches.targetFiles, request.rawTarget, () => resolveTargetFile(app, request.rawTarget, request.sourcePath));

  if (!targetFile) return null;
  if (isPathExcluded(targetFile.path, excludeRegexps.target)) return null;

  const linkDisplayText = request.linkDisplayText ?? targetFile.basename;
  const sourceHeading = request.sourceHeading ?? findSourceHeadingBefore(app, request.sourcePath, request);

  return getOrCreateRenderMatch(
    app,
    settings.templates,
    targetFile,
    request.rawTarget,
    linkDisplayText,
    request.linkDisplayText,
    sourceHeading,
    request.sourcePath,
    caches.renderMatches,
    request.directive?.templateName,
  );
}

export function createTemplateContext(app: App, targetFile: TFile, linkDestination: string, linkDisplayText: string, sourcePath: string): TemplateContext {
  return {
    basename: targetFile.basename,
    linkDestination,
    linkDisplayText,
    path: targetFile.path,
    title: targetFile.basename,
    wikilink: app.fileManager.generateMarkdownLink(targetFile, sourcePath, getLinkSubpath(linkDestination), linkDisplayText),
    frontmatter: app.metadataCache.getFileCache(targetFile)?.frontmatter ?? {},
  };
}

export function createRenderMatch(app: App, templates: LinkTemplate[], targetFile: TFile, linkDestination: string, linkDisplayText: string, explicitLinkDisplayText: string | null, sourceHeading: string, sourcePath: string, templateName?: string): WikilinkRenderMatch | null {
  const templateContext = createTemplateContext(app, targetFile, linkDestination, linkDisplayText, sourcePath);
  const template = chooseTemplate(templates, { sourceHeading, templateContext, readFrontmatter: parseFrontMatterEntry }, templateName);

  if (!template) return null;

  return {
    rawTarget: linkDestination,
    linkDisplayText: explicitLinkDisplayText,
    originalWikilink: formatOriginalWikilink(linkDestination, explicitLinkDisplayText),
    template,
    templateContext,
    sourceHeading,
    sourcePath,
    targetFile,
    targetPath: targetFile.path,
    renderKey: templateRenderKey(template),
  };
}

export function getOrCreateRenderMatch(app: App, templates: LinkTemplate[], targetFile: TFile, linkDestination: string, linkDisplayText: string, explicitLinkDisplayText: string | null, sourceHeading: string, sourcePath: string, cache: Map<string, WikilinkRenderMatch | null>, templateName?: string): WikilinkRenderMatch | null {
  const key = renderKey(sourcePath, targetFile.path, renderKey(linkDestination, linkDisplayText), sourceHeading, templateName === undefined ? 'auto' : `template=${templateName}`);

  return getOrCompute(cache, key, () => createRenderMatch(app, templates, targetFile, linkDestination, linkDisplayText, explicitLinkDisplayText, sourceHeading, sourcePath, templateName));
}

export function getRenderedParts(app: App, match: WikilinkRenderMatch, cache: Map<string, Promise<RenderedTemplateParts>>): Promise<RenderedTemplateParts> {
  const key = renderKey(
    match.templateContext.linkDestination,
    match.templateContext.linkDisplayText,
    match.sourceHeading,
    match.targetPath,
    templateRenderKey(match.template),
  );

  return getOrCompute(cache, key, () => renderTemplate(app, match.targetFile, match.template, match.templateContext, match.template.collapseSpaces));
}

export function parseWikilinkTarget(raw: string): { target: string; linkDisplayText: string | null } {
  const pipeIndex = raw.indexOf('|');

  if (pipeIndex === -1) {
    return { target: raw.trim(), linkDisplayText: null };
  }

  const rawTarget = raw.substring(0, pipeIndex);
  const target = (rawTarget.endsWith('\\') ? rawTarget.slice(0, -1) : rawTarget).trim();
  const linkDisplayText = raw.substring(pipeIndex + 1).trim();

  return { target, linkDisplayText: linkDisplayText || null };
}

export function findWikilinkTokens(text: string, baseOffset: number): WikilinkToken[] {
  const tokens: WikilinkToken[] = [];
  const regex = /\[\[([^\]\n]+)\]\]/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const linkStart = match.index;

    if (text[linkStart - 1] === '!') continue;
    if (isEscaped(text, linkStart)) continue;

    const { target, linkDisplayText } = parseWikilinkTarget(match[1].trim());

    if (!target) continue;

    const from = baseOffset + linkStart;
    const marker = parseWikilinkDirective(text, regex.lastIndex);

    tokens.push({
      from, to: from + match[0].length, rawTarget: target, linkDisplayText,
      marker: marker ? { ...marker, from: baseOffset + marker.from, to: baseOffset + marker.to } : undefined,
    });
  }

  return tokens;
}

function isEscaped(text: string, index: number): boolean {
  let slashCount = 0;

  for (let current = index - 1; current >= 0 && text[current] === '\\'; current -= 1) {
    slashCount += 1;
  }

  return slashCount % 2 === 1;
}

function getLinkSubpath(linkDestination: string): string {
  return parseLinktext(linkDestination).subpath;
}

function findSourceHeadingBefore(app: App, sourcePath: string, request: WikilinkRenderRequest): string {
  if (request.sourceLine === undefined) return '';

  return findHeadingBeforeLine(app, sourcePath, request.sourceLine);
}

export function findHeadingBeforeLine(app: App, sourcePath: string, line: number): string {
  const sourceFile = app.vault.getAbstractFileByPath(sourcePath);

  if (!(sourceFile instanceof TFile)) return '';

  const headings = app.metadataCache.getFileCache(sourceFile)?.headings ?? [];
  let result = '';

  for (const heading of headings) {
    if (heading.position.start.line >= line) break;
    result = heading.heading;
  }

  return result;
}
