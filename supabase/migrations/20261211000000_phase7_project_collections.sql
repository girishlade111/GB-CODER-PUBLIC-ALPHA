-- ============================================================================
-- GB CODER IDE - PHASE 7: PRIVATE & PUBLIC PROJECT COLLECTIONS
-- ============================================================================
-- Migration: 20261211000000_phase7_project_collections.sql
-- Description:
-- 1. Creates public.project_collections (private by default) with strict
--    owner_id RLS, immutable field protection, and revocable public_slug.
-- 2. Creates public.collection_projects with composite PK, uniqueness, and
--    cross-table ownership RLS enforcing both collection and cloud project
--    belong to auth.uid().
-- 3. Creates public.public_collection_items storing ONLY explicitly selected,
--    secret-sanitized project snapshots for published collections.
-- 4. Exposes read-only SECURITY DEFINER RPC public.get_public_collection_by_slug(TEXT)
--    for unauthenticated/guest viewing without exposing owner_id, private
--    collections, private projects, or enumeration capabilities.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PART 1: PROJECT COLLECTIONS TABLE & RLS
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.project_collections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1 AND char_length(name) <= 100),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  icon TEXT NOT NULL DEFAULT 'folder' CHECK (
    icon IN ('folder', 'layers', 'code', 'rocket', 'sparkles', 'book', 'globe', 'box', 'terminal', 'cpu')
  ),
  color TEXT NOT NULL DEFAULT 'accent' CHECK (
    color IN ('accent', 'teal', 'amber', 'neutral', 'success', 'danger')
  ),
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  public_slug TEXT UNIQUE CHECK (
    public_slug IS NULL OR public_slug ~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$'
  ),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  published_at TIMESTAMPTZ,
  CONSTRAINT project_collections_public_slug_consistency CHECK (
    (visibility = 'private' AND public_slug IS NULL)
    OR (visibility = 'public' AND public_slug IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS project_collections_owner_updated_idx
  ON public.project_collections(owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS project_collections_public_slug_idx
  ON public.project_collections(public_slug)
  WHERE visibility = 'public' AND public_slug IS NOT NULL;

CREATE OR REPLACE FUNCTION public.handle_project_collection_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now());
    NEW.updated_at := pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now());
    IF NEW.visibility = 'private' THEN
      NEW.public_slug := NULL;
      NEW.published_at := NULL;
    ELSIF NEW.published_at IS NULL THEN
      NEW.published_at := pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now());
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Cannot modify collection id';
  END IF;
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    RAISE EXCEPTION 'Cannot reassign collection owner_id';
  END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Cannot modify collection created_at';
  END IF;

  NEW.updated_at := pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now());
  IF NEW.visibility = 'private' THEN
    NEW.public_slug := NULL;
    NEW.published_at := NULL;
  ELSIF OLD.visibility = 'private' AND NEW.visibility = 'public' AND NEW.published_at IS NULL THEN
    NEW.published_at := pg_catalog.timezone('utc'::pg_catalog.text, pg_catalog.now());
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_project_collection_before_write() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.handle_project_collection_before_write() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_project_collection_before_write ON public.project_collections;
CREATE TRIGGER trg_project_collection_before_write
  BEFORE INSERT OR UPDATE ON public.project_collections
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_project_collection_before_write();

ALTER TABLE public.project_collections ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.project_collections FROM PUBLIC;
REVOKE ALL ON public.project_collections FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.project_collections TO authenticated;
GRANT ALL ON public.project_collections TO service_role;

DROP POLICY IF EXISTS "Users can view own collections" ON public.project_collections;
CREATE POLICY "Users can view own collections"
  ON public.project_collections
  FOR SELECT
  TO authenticated
  USING (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Users can insert own collections" ON public.project_collections;
CREATE POLICY "Users can insert own collections"
  ON public.project_collections
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Users can update own collections" ON public.project_collections;
CREATE POLICY "Users can update own collections"
  ON public.project_collections
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Users can delete own collections" ON public.project_collections;
CREATE POLICY "Users can delete own collections"
  ON public.project_collections
  FOR DELETE
  TO authenticated
  USING (auth.uid() = owner_id);

-- ----------------------------------------------------------------------------
-- PART 2: COLLECTION PROJECT MEMBERSHIP TABLE & RLS
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.collection_projects (
  collection_id UUID NOT NULL REFERENCES public.project_collections(id) ON DELETE CASCADE,
  cloud_project_id UUID NOT NULL REFERENCES public.cloud_projects(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  is_publishable BOOLEAN NOT NULL DEFAULT false,
  added_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  PRIMARY KEY (collection_id, cloud_project_id)
);

CREATE INDEX IF NOT EXISTS collection_projects_owner_idx
  ON public.collection_projects(owner_id, collection_id, position);
CREATE INDEX IF NOT EXISTS collection_projects_project_idx
  ON public.collection_projects(cloud_project_id);

ALTER TABLE public.collection_projects ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.collection_projects FROM PUBLIC;
REVOKE ALL ON public.collection_projects FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.collection_projects TO authenticated;
GRANT ALL ON public.collection_projects TO service_role;

DROP POLICY IF EXISTS "Users can view own collection memberships" ON public.collection_projects;
CREATE POLICY "Users can view own collection memberships"
  ON public.collection_projects
  FOR SELECT
  TO authenticated
  USING (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Users can insert own collection memberships" ON public.collection_projects;
CREATE POLICY "Users can insert own collection memberships"
  ON public.collection_projects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = owner_id
    AND EXISTS (
      SELECT 1 FROM public.project_collections c
      WHERE c.id = collection_id AND c.owner_id = auth.uid()
    )
    AND EXISTS (
      SELECT 1 FROM public.cloud_projects p
      WHERE p.id = cloud_project_id AND p.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Users can update own collection memberships" ON public.collection_projects;
CREATE POLICY "Users can update own collection memberships"
  ON public.collection_projects
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (
    auth.uid() = owner_id
    AND EXISTS (
      SELECT 1 FROM public.project_collections c
      WHERE c.id = collection_id AND c.owner_id = auth.uid()
    )
    AND EXISTS (
      SELECT 1 FROM public.cloud_projects p
      WHERE p.id = cloud_project_id AND p.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Users can delete own collection memberships" ON public.collection_projects;
CREATE POLICY "Users can delete own collection memberships"
  ON public.collection_projects
  FOR DELETE
  TO authenticated
  USING (auth.uid() = owner_id);

-- ----------------------------------------------------------------------------
-- PART 3: SANITIZED PUBLIC COLLECTION SNAPSHOT ITEMS & REVOCATION TRIGGER
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.public_collection_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_id UUID NOT NULL REFERENCES public.project_collections(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source_project_key TEXT NOT NULL CHECK (
    char_length(btrim(source_project_key)) >= 1 AND char_length(source_project_key) <= 128
  ),
  project_name TEXT NOT NULL CHECK (
    char_length(btrim(project_name)) >= 1 AND char_length(project_name) <= 100
  ),
  project_type TEXT NOT NULL CHECK (project_type IN ('plain', 'react', 'vue')),
  editor_style TEXT NOT NULL CHECK (editor_style IN ('plain', 'vscode')),
  entry TEXT,
  file_count INTEGER NOT NULL DEFAULT 0 CHECK (file_count >= 0),
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  sanitized_files JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(sanitized_files) = 'array'),
  published_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_public_collection_item_source UNIQUE (collection_id, source_project_key)
);

CREATE INDEX IF NOT EXISTS public_collection_items_col_pos_idx
  ON public.public_collection_items(collection_id, position ASC);

ALTER TABLE public.public_collection_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.public_collection_items FROM PUBLIC;
REVOKE ALL ON public.public_collection_items FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.public_collection_items TO authenticated;
GRANT ALL ON public.public_collection_items TO service_role;

DROP POLICY IF EXISTS "Owners can view own public collection items" ON public.public_collection_items;
CREATE POLICY "Owners can view own public collection items"
  ON public.public_collection_items
  FOR SELECT
  TO authenticated
  USING (auth.uid() = owner_id);

DROP POLICY IF EXISTS "Owners can insert own public collection items" ON public.public_collection_items;
CREATE POLICY "Owners can insert own public collection items"
  ON public.public_collection_items
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = owner_id
    AND EXISTS (
      SELECT 1 FROM public.project_collections c
      WHERE c.id = collection_id AND c.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Owners can update own public collection items" ON public.public_collection_items;
CREATE POLICY "Owners can update own public collection items"
  ON public.public_collection_items
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (
    auth.uid() = owner_id
    AND EXISTS (
      SELECT 1 FROM public.project_collections c
      WHERE c.id = collection_id AND c.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Owners can delete own public collection items" ON public.public_collection_items;
CREATE POLICY "Owners can delete own public collection items"
  ON public.public_collection_items
  FOR DELETE
  TO authenticated
  USING (auth.uid() = owner_id);

CREATE OR REPLACE FUNCTION public.cleanup_unpublished_collection_items()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.visibility = 'private' AND OLD.visibility = 'public' THEN
    DELETE FROM public.public_collection_items
    WHERE collection_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_unpublished_collection_items() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_unpublished_collection_items() TO service_role, postgres;

DROP TRIGGER IF EXISTS trg_cleanup_unpublished_collection_items ON public.project_collections;
CREATE TRIGGER trg_cleanup_unpublished_collection_items
  AFTER UPDATE OF visibility ON public.project_collections
  FOR EACH ROW
  EXECUTE FUNCTION public.cleanup_unpublished_collection_items();

-- ----------------------------------------------------------------------------
-- PART 4: SAFE READ-ONLY PUBLIC ACCESS RPC (NO ENUMERATION, NO OWNER LEAK)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_public_collection_by_slug(p_slug TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_col public.project_collections%ROWTYPE;
  v_projects JSONB;
BEGIN
  IF p_slug IS NULL OR p_slug !~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$' THEN
    RETURN NULL;
  END IF;

  SELECT *
  INTO v_col
  FROM public.project_collections c
  WHERE c.public_slug = p_slug
    AND c.visibility = 'public'
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', i.id,
        'sourceProjectKey', i.source_project_key,
        'projectName', i.project_name,
        'projectType', i.project_type,
        'editorStyle', i.editor_style,
        'entry', i.entry,
        'fileCount', i.file_count,
        'position', i.position,
        'files', i.sanitized_files,
        'publishedAt', i.published_at
      )
      ORDER BY i.position ASC, i.published_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_projects
  FROM public.public_collection_items i
  WHERE i.collection_id = v_col.id;

  RETURN pg_catalog.jsonb_build_object(
    'collection', pg_catalog.jsonb_build_object(
      'id', v_col.id,
      'name', v_col.name,
      'description', v_col.description,
      'icon', v_col.icon,
      'color', v_col.color,
      'publicSlug', v_col.public_slug,
      'publishedAt', v_col.published_at,
      'updatedAt', v_col.updated_at
    ),
    'projects', v_projects
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_collection_by_slug(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_collection_by_slug(TEXT) TO anon, authenticated, service_role;
