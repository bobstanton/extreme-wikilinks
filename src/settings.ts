export type HeadingMatchMode = 'exact' | 'regex';

export interface ExcludePattern {
  pattern: string;
  matchSource: boolean;
  matchTarget: boolean;
}

export interface LinkTemplate {
  id: string;
  body: string;
  enabled: boolean;
  collapseSpaces: boolean;
  targetProperty: string;
  targetValue: string;
  sourceHeading: string;
  sourceHeadingMatch: HeadingMatchMode;
}

export interface ExtremeWikilinksSettings {
  checkForUpdates: boolean;
  excludePatterns: ExcludePattern[];
  templates: LinkTemplate[];
}

export const DEFAULT_SETTINGS: ExtremeWikilinksSettings = {
  checkForUpdates: true,
  excludePatterns: [],
  templates: [createTemplate({
    body: '{this.icon} [[{this.linkDestination}|{this.linkDisplayText} {this.Distance}]]',
  })],
};

const HEADING_MATCH_MODES = ['exact', 'regex'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function textOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

export function normalizeSettings(saved: unknown): ExtremeWikilinksSettings {
  const settings = isRecord(saved) ? saved : {};

  return {
    checkForUpdates: booleanOr(settings.checkForUpdates, true),
    templates: listOf(settings.templates ?? DEFAULT_SETTINGS.templates).filter(isRecord).map(normalizeTemplate),
    excludePatterns: listOf(settings.excludePatterns).filter(isRecord).map(normalizeExcludePattern),
  };
}

export function createExcludePattern(pattern = '\\.tmp$'): ExcludePattern {
  return {
    pattern,
    matchSource: true,
    matchTarget: false,
  };
}

export function createTemplate(overrides: Partial<LinkTemplate> = {}): LinkTemplate {
  return {
    id: '',
    body: '{this.wikilink}',
    enabled: true,
    collapseSpaces: true,
    targetProperty: '',
    targetValue: '',
    sourceHeading: '',
    sourceHeadingMatch: 'exact',
    ...overrides,
  };
}

function normalizeExcludePattern(item: Record<string, unknown>): ExcludePattern {
  return {
    pattern: textOr(item.pattern, ''),
    matchSource: booleanOr(item.matchSource, true),
    matchTarget: booleanOr(item.matchTarget, false),
  };
}

function normalizeTemplate(template: Record<string, unknown>): LinkTemplate {
  return {
    id: textOr(template.id, ''),
    body: textOr(template.body, ''),
    enabled: booleanOr(template.enabled, true),
    collapseSpaces: booleanOr(template.collapseSpaces, true),
    targetProperty: textOr(template.targetProperty, ''),
    targetValue: textOr(template.targetValue, ''),
    sourceHeading: textOr(template.sourceHeading, ''),
    sourceHeadingMatch: HEADING_MATCH_MODES.find(mode => mode === template.sourceHeadingMatch) ?? 'exact',
  };
}
