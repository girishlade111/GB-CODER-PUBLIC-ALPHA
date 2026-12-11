import React from 'react';
import {
  BookOpen,
  Box,
  Code2,
  Cpu,
  Folder,
  Globe,
  Layers,
  Rocket,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type {
  CollectionColorKey,
  CollectionIconKey,
} from '../../services/collections/collectionTypes';

export const COLLECTION_ICON_LABELS: Record<CollectionIconKey, string> = {
  folder: 'Folder',
  layers: 'Stack',
  code: 'Code',
  rocket: 'Launch',
  sparkles: 'Featured',
  book: 'Docs',
  globe: 'Web',
  box: 'Package',
  terminal: 'CLI',
  cpu: 'System',
};

export const COLLECTION_COLOR_META: Record<
  CollectionColorKey,
  { label: string; iconSurfaceClass: string; swatchClass: string }
> = {
  accent: {
    label: 'VS Code Blue',
    iconSurfaceClass: 'bg-accent-subtle text-accent border-accent/30',
    swatchClass: 'bg-accent',
  },
  teal: {
    label: 'Teal',
    iconSurfaceClass: 'bg-success-subtle text-success border-success/30',
    swatchClass: 'bg-success',
  },
  amber: {
    label: 'Amber',
    iconSurfaceClass: 'bg-warning-subtle text-warning border-warning/30',
    swatchClass: 'bg-warning',
  },
  neutral: {
    label: 'Slate',
    iconSurfaceClass: 'bg-surface-overlay text-content-secondary border-stroke-strong',
    swatchClass: 'bg-content-muted',
  },
  success: {
    label: 'Emerald',
    iconSurfaceClass: 'bg-success-subtle text-success border-success/30',
    swatchClass: 'bg-success',
  },
  danger: {
    label: 'Crimson',
    iconSurfaceClass: 'bg-danger-subtle text-danger border-danger/30',
    swatchClass: 'bg-danger',
  },
};

export const renderCollectionIcon = (
  icon: CollectionIconKey | undefined,
  className = 'h-4 w-4',
): React.ReactNode => {
  switch (icon) {
    case 'layers':
      return <Layers className={className} aria-hidden />;
    case 'code':
      return <Code2 className={className} aria-hidden />;
    case 'rocket':
      return <Rocket className={className} aria-hidden />;
    case 'sparkles':
      return <Sparkles className={className} aria-hidden />;
    case 'book':
      return <BookOpen className={className} aria-hidden />;
    case 'globe':
      return <Globe className={className} aria-hidden />;
    case 'box':
      return <Box className={className} aria-hidden />;
    case 'terminal':
      return <Terminal className={className} aria-hidden />;
    case 'cpu':
      return <Cpu className={className} aria-hidden />;
    case 'folder':
    default:
      return <Folder className={className} aria-hidden />;
  }
};

export const formatCollectionTimestamp = (epochOrIso: number | string): string => {
  const ms = typeof epochOrIso === 'number' ? epochOrIso : new Date(epochOrIso).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return 'Unknown';
  const elapsed = Date.now() - ms;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (elapsed < minute) return 'just now';
  if (elapsed < hour) return `${Math.floor(elapsed / minute)}m ago`;
  if (elapsed < day) return `${Math.floor(elapsed / hour)}h ago`;
  if (elapsed < 7 * day) return `${Math.floor(elapsed / day)}d ago`;

  return new Date(ms).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
};
