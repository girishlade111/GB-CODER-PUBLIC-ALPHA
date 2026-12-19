/**
 * MR-13 Multi-Active Preview Router.
 *
 * Manages multiple concurrent browser-local previews across runtime dev servers
 * (WebContainer) and virtual in-process HTTP handlers (Python WSGI/ASGI, PHP,
 * WordPress, Ruby Rack, Blazor WASM bundles).
 *
 * Strictly project-scoped. Zero external proxies.
 */

export type PreviewTargetKind = 'dev-server' | 'virtual-http' | 'static-bundle' | 'plot-artifact';

export interface PreviewRoute {
  id: string;
  projectId: string;
  label: string;
  runtimeId: string;
  kind: PreviewTargetKind;
  url?: string;
  activePath: string;
  status: 'starting' | 'ready' | 'error' | 'stopped';
  lastStatusCode?: number;
  lastUpdatedAt: number;
  dispatch?: (path: string, method?: 'GET' | 'POST', body?: string) => Promise<{
    html?: string;
    body?: string;
    statusCode: number;
    mimeType?: string;
  }>;
}

export class PreviewRouter {
  private routes = new Map<string, PreviewRoute>();
  private activePreviewIdByProject = new Map<string, string>();
  private listeners = new Set<() => void>();

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(): void {
    for (const l of this.listeners) {
      try { l(); } catch {}
    }
  }

  public register(route: PreviewRoute): void {
    if (route.url && !/^https?:\/\/(?:localhost|127\.0\.0\.1|[^/]*\.webcontainer-api\.io|[^/]*\.local-credentialless\.webcontainer-api\.io)/i.test(route.url)) {
      throw new Error(`PreviewRouter rejected non-local preview URL: "${route.url}".`);
    }
    this.routes.set(route.id, { ...route, lastUpdatedAt: Date.now() });
    if (!this.activePreviewIdByProject.has(route.projectId)) {
      this.activePreviewIdByProject.set(route.projectId, route.id);
    }
    this.notify();
  }

  public unregister(routeId: string): void {
    const existing = this.routes.get(routeId);
    if (!existing) return;
    this.routes.delete(routeId);
    if (this.activePreviewIdByProject.get(existing.projectId) === routeId) {
      const next = this.listByProject(existing.projectId)[0];
      if (next) this.activePreviewIdByProject.set(existing.projectId, next.id);
      else this.activePreviewIdByProject.delete(existing.projectId);
    }
    this.notify();
  }

  public selectActive(projectId: string, routeId: string): void {
    const route = this.routes.get(routeId);
    if (!route || route.projectId !== projectId) {
      throw new Error(`Preview "${routeId}" does not belong to project "${projectId}".`);
    }
    this.activePreviewIdByProject.set(projectId, routeId);
    this.notify();
  }

  public getActive(projectId: string): PreviewRoute | null {
    const id = this.activePreviewIdByProject.get(projectId);
    return id ? (this.routes.get(id) ?? null) : null;
  }

  public listByProject(projectId: string): PreviewRoute[] {
    return [...this.routes.values()]
      .filter((r) => r.projectId === projectId)
      .sort((a, b) => b.lastUpdatedAt - a.lastUpdatedAt);
  }

  public async navigate(routeId: string, path: string, method: 'GET' | 'POST' = 'GET', body?: string) {
    const route = this.routes.get(routeId);
    if (!route) throw new Error(`Preview route "${routeId}" not found.`);
    if (!route.dispatch) {
      route.activePath = path;
      route.lastUpdatedAt = Date.now();
      this.notify();
      return { statusCode: 200, mimeType: 'text/html', html: '' };
    }
    const res = await route.dispatch(path, method, body);
    this.routes.set(routeId, {
      ...route,
      activePath: path,
      lastStatusCode: res.statusCode,
      status: res.statusCode >= 500 ? 'error' : 'ready',
      lastUpdatedAt: Date.now(),
    });
    this.notify();
    return res;
  }

  public stopProject(projectId: string): void {
    for (const r of this.listByProject(projectId)) {
      this.routes.delete(r.id);
    }
    this.activePreviewIdByProject.delete(projectId);
    this.notify();
  }
}

export const defaultPreviewRouter = new PreviewRouter();
