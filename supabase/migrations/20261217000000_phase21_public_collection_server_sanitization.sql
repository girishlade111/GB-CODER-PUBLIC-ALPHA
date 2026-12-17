-- ============================================================================
-- Phase 21: Server-Side Public Collection Snapshot Sanitization
--
-- Enforces sensitive-file exclusion and secret redaction directly inside
-- PostgreSQL via a BEFORE INSERT OR UPDATE trigger on
-- `public.public_collection_items`, so direct PostgREST writes cannot bypass
-- client-side `sanitizeProjectForPublicCollection()` filtering.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sanitize_public_collection_files(p_files JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_elem JSONB;
  v_path TEXT;
  v_base TEXT;
  v_content TEXT;
  v_result JSONB := '[]'::jsonb;
BEGIN
  IF p_files IS NULL OR pg_catalog.jsonb_typeof(p_files) <> 'array' THEN
    RETURN '[]'::jsonb;
  END IF;

  FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(p_files)
  LOOP
    IF pg_catalog.jsonb_typeof(v_elem) <> 'object' THEN
      CONTINUE;
    END IF;

    v_path := pg_catalog.btrim(COALESCE(v_elem->>'path', ''));
    IF v_path = ''
       OR v_path ~ '^[/\\]'
       OR v_path ~ '^[A-Za-z]:'
       OR v_path ~ '(^|[/\\])\.\.([/\\]|$)'
       OR pg_catalog.strpos(v_path, chr(0)) > 0 THEN
      CONTINUE;
    END IF;

    v_path := pg_catalog.replace(v_path, '\', '/');
    v_base := pg_catalog.lower(pg_catalog.regexp_replace(v_path, '^.*/', ''));

    -- Block sensitive env, key, certificate, and credential filenames
    IF v_base ~ '^\.env(\.|$)'
       AND v_base !~ '(example|sample|template)' THEN
      CONTINUE;
    END IF;
    IF v_base ~ '\.(pem|key|p12|pfx|jks|keystore)$'
       OR v_base ~ '^(id_rsa|id_ed25519|id_ecdsa)(\.pub)?$'
       OR v_base IN ('.npmrc', '.pypirc', '.netrc', '.dockercfg', 'credentials.json', 'service-account.json') THEN
      CONTINUE;
    END IF;

    v_content := COALESCE(v_elem->>'content', '');
    -- Redact common API keys, PATs, and Bearer tokens server-side
    v_content := pg_catalog.regexp_replace(v_content, 'AIza[0-9A-Za-z_-]{35}', '[REDACTED_API_KEY]', 'g');
    v_content := pg_catalog.regexp_replace(v_content, '\m(gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{22,})\M', '[REDACTED_GH_TOKEN]', 'g');
    v_content := pg_catalog.regexp_replace(v_content, '\msk-(ant-|proj-)?[0-9A-Za-z_-]{20,}\M', '[REDACTED_API_KEY]', 'g');
    v_content := pg_catalog.regexp_replace(v_content, 'Bearer\s+[A-Za-z0-9._~+/-]+=*', 'Bearer [REDACTED_TOKEN]', 'g');

    v_result := v_result || pg_catalog.jsonb_build_array(
      v_elem || pg_catalog.jsonb_build_object('path', v_path, 'content', v_content)
    );
  END LOOP;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.sanitize_public_collection_files(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sanitize_public_collection_files(JSONB) TO authenticated, service_role, postgres;

CREATE OR REPLACE FUNCTION public.enforce_public_collection_item_sanitization()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.sanitized_files := public.sanitize_public_collection_files(NEW.sanitized_files);
  NEW.file_count := pg_catalog.jsonb_array_length(NEW.sanitized_files);
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_public_collection_item_sanitization() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_public_collection_item_sanitization() TO service_role, postgres;

DROP TRIGGER IF EXISTS trg_enforce_public_collection_item_sanitization ON public.public_collection_items;
CREATE TRIGGER trg_enforce_public_collection_item_sanitization
  BEFORE INSERT OR UPDATE OF sanitized_files ON public.public_collection_items
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_public_collection_item_sanitization();
