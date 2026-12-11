import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  listCollectionsWithItems,
  subscribeToCollectionsUpdates,
} from '../services/collections/collectionDatabase';
import type {
  CollectionMembershipRecord,
  CollectionRecord,
} from '../services/collections/collectionTypes';

export interface UseCollectionsState {
  collections: CollectionRecord[];
  membershipsByCollection: Map<string, CollectionMembershipRecord[]>;
  collectionsByProject: Map<string, CollectionRecord[]>;
  isLoading: boolean;
  error: string | null;
  refreshCollections: () => Promise<void>;
}

export const useCollections = (): UseCollectionsState => {
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [membershipsByCollection, setMembershipsByCollection] = useState<
    Map<string, CollectionMembershipRecord[]>
  >(() => new Map());
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshCollections = useCallback(async () => {
    try {
      setError(null);
      const rows = await listCollectionsWithItems();
      setCollections(rows.map((r) => r.collection));
      const map = new Map<string, CollectionMembershipRecord[]>();
      for (const row of rows) {
        map.set(row.collection.id, row.items);
      }
      setMembershipsByCollection(map);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load local collections.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshCollections();
    return subscribeToCollectionsUpdates(() => {
      void refreshCollections();
    });
  }, [refreshCollections]);

  const collectionsByProject = useMemo(() => {
    const colById = new Map(collections.map((c) => [c.id, c]));
    const byProject = new Map<string, CollectionRecord[]>();
    for (const [colId, items] of membershipsByCollection.entries()) {
      const col = colById.get(colId);
      if (!col) continue;
      for (const item of items) {
        const list = byProject.get(item.projectId) ?? [];
        list.push(col);
        byProject.set(item.projectId, list);
      }
    }
    return byProject;
  }, [collections, membershipsByCollection]);

  return {
    collections,
    membershipsByCollection,
    collectionsByProject,
    isLoading,
    error,
    refreshCollections,
  };
};
