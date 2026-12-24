/**
 * Core types for Phase 10 Visual Source Editing & Live Element Inspection (#154).
 */

export const VISUAL_EDIT_CHANNEL = 'gb-coder:visual-edit';
export const VISUAL_EDIT_VERSION = 1;
export const MAX_VISUAL_EDIT_PAYLOAD_BYTES = 64 * 1024;
export const MAX_VISUAL_EDIT_TEXT_LEN = 240;

export const ALLOWED_VISUAL_CSS_PROPERTIES = [
  'color',
  'background-color',
  'font-size',
  'font-weight',
  'line-height',
  'padding',
  'margin',
  'width',
  'height',
  'border-width',
  'border-style',
  'border-color',
  'border-radius',
  'display',
  'flex-direction',
  'justify-content',
  'align-items',
  'gap',
  'grid-template-columns',
] as const;

export type VisualCssProperty = (typeof ALLOWED_VISUAL_CSS_PROPERTIES)[number];

export type MappingConfidence = 'verified' | 'ambiguous' | 'stale' | 'unsupported';

export interface VisualEditSourceEntry {
  markerId: string;
  projectId: string;
  path: string;
  fileHash: string;
  tagName: string;
  idAttr?: string;
  classAttr?: string;
  startOffset: number;
  openTagEnd: number;
  line: number;
  column: number;
  inlineStyleValue?: string;
  styleAttrStart?: number;
  styleAttrEnd?: number;
}

export interface VisualEditSourceMap {
  projectId: string;
  revision: string;
  entryHtmlPath: string;
  entryFileHash: string;
  markers: Record<string, VisualEditSourceEntry>;
  cssFileHashes: Record<string, string>;
}

export interface AncestorBreadcrumb {
  tagName: string;
  id?: string;
  classes: string[];
  markerId?: string;
}

export interface SelectedElementInfo {
  projectId: string;
  sessionId: string;
  revision: string;
  markerId: string | null;
  tagName: string;
  id: string;
  classes: string[];
  inlineStyle: string;
  ancestors: AncestorBreadcrumb[];
  computedStyles: Partial<Record<VisualCssProperty, string>>;
  logicalViewport: { width: number; height: number } | null;
}

export interface CssRuleDeclaration {
  property: string;
  value: string;
  startOffset: number;
  endOffset: number;
}

export interface MatchedCssRule {
  id: string;
  filePath: string;
  fileHash: string;
  sourceKind: 'external-css' | 'embedded-style';
  selector: string;
  mediaQuery: string | null;
  line: number;
  openBraceOffset: number;
  closeBraceOffset: number;
  declarations: CssRuleDeclaration[];
  estimatedMatchCount: number;
  isShared: boolean;
  specificity: number;
}

export type EditTargetKind = 'inline' | 'css-rule';

export interface StagedStyleChange {
  property: VisualCssProperty;
  value: string;
}

export interface VisualSourcePatchProposal {
  projectId: string;
  revision: string;
  filePath: string;
  expectedFileHash: string;
  originalContent: string;
  proposedContent: string;
  targetKind: EditTargetKind;
  scopeDescription: string;
  isSharedScope: boolean;
  changes: StagedStyleChange[];
  affectedLineStart: number;
  affectedLineEnd: number;
  warning?: string;
}

export type VisualEditBridgeMessage =
  | {
      channel: typeof VISUAL_EDIT_CHANNEL;
      version: typeof VISUAL_EDIT_VERSION;
      type: 'element-selected';
      projectId: string;
      sessionId: string;
      revision: string;
      element: Omit<SelectedElementInfo, 'projectId' | 'sessionId' | 'revision'>;
    }
  | {
      channel: typeof VISUAL_EDIT_CHANNEL;
      version: typeof VISUAL_EDIT_VERSION;
      type: 'inspect-exited';
      projectId: string;
      sessionId: string;
      revision: string;
    };
