import React, { useEffect, useMemo } from 'react';
import { Code2 } from 'lucide-react';
import { PREVIEW_STORAGE_SHIM_SCRIPT } from '../services/consoleBridge';

interface PreviewSharePageProps {
  html: string;
  css: string;
  javascript: string;
  shortId?: string;
  isLoading?: boolean;
  error?: string | null;
}

/**
 * Safely serializes a JavaScript string for embedding inside an HTML `<script>`
 * element so untrusted characters (`<`, `>`, U+2028, U+2029) cannot terminate
 * the surrounding script block or corrupt string literals.
 */
const serializeForInlineScript = (value: string): string =>
  JSON.stringify(String(value ?? ''))
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

const PreviewSharePage: React.FC<PreviewSharePageProps> = ({
  html,
  css,
  javascript,
  shortId = '',
  isLoading = false,
  error = null,
}) => {
  const sanitizeCode = (code: string, language: 'html' | 'css'): string => {
    if (language === 'html') {
      return code
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
        .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/javascript\s*:/gi, '')
        .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '');
    }

    return code
      .replace(/expression\s*\(/gi, '')
      .replace(/behavior\s*:/gi, '')
      .replace(/-moz-binding\s*:/gi, '');
  };

  const srcDoc = useMemo(() => {
    const sanitizedHtml = sanitizeCode(html, 'html');
    const sanitizedCss = sanitizeCode(css, 'css');
    const serializedUserScript = serializeForInlineScript(javascript);

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; object-src 'none'; base-uri 'none';">
    <title>Preview</title>
    ${PREVIEW_STORAGE_SHIM_SCRIPT}
    <style>
        body {
            margin: 0;
            padding: 16px;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: white;
            color: #333;
        }
        ${sanitizedCss}
    </style>
</head>
<body>
    ${sanitizedHtml}
    <script>
        window.addEventListener('error', (e) => {
            console.error(e.message || 'Unknown preview error');
        });

        const waitForDocument = () => {
            return new Promise((resolve) => {
                if (document.readyState === 'complete' || document.readyState === 'interactive') {
                    resolve();
                } else {
                    document.addEventListener('DOMContentLoaded', resolve, { once: true });
                }
            });
        };

        const executeUserCode = async () => {
            try {
                await waitForDocument();
                const userScript = ${serializedUserScript};
                const scriptEl = document.createElement('script');
                scriptEl.textContent = userScript;
                document.body.appendChild(scriptEl);
            } catch (error) {
                console.error(error && error.message ? error.message : 'Execution error');
            }
        };

        executeUserCode();
    </script>
</body>
</html>`;
  }, [html, css, javascript]);

  const editorUrl = shortId ? `/app/?fork=${encodeURIComponent(shortId)}` : '/app/';

  useEffect(() => {
    const previousHtmlOverflow = document.documentElement.style.overflow;
    const previousBodyOverflow = document.body.style.overflow;
    const previousBodyMargin = document.body.style.margin;

    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    document.body.style.margin = '0';

    return () => {
      document.documentElement.style.overflow = previousHtmlOverflow;
      document.body.style.overflow = previousBodyOverflow;
      document.body.style.margin = previousBodyMargin;
    };
  }, []);

  if (isLoading) {
    return (
      <div className="fixed inset-0 flex h-screen w-screen flex-col items-center justify-center overflow-hidden bg-product text-white">
        <div className="mb-4 flex items-center gap-3">
          <span className="text-3xl font-bold tracking-[0.14em]">LADE</span>
          <span className="h-2 w-2 rounded-full bg-white" />
          <span className="text-3xl font-bold tracking-[0.14em]">STACK</span>
        </div>
        <p className="mb-4 text-sm text-gray-400">Loading preview...</p>
        <div className="flex gap-2">
          <span className="h-2 w-2 animate-bounce rounded-full bg-gray-400" />
          <span className="h-2 w-2 animate-bounce rounded-full bg-gray-400 [animation-delay:150ms]" />
          <span className="h-2 w-2 animate-bounce rounded-full bg-gray-400 [animation-delay:300ms]" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="fixed inset-0 flex h-screen w-screen items-center justify-center overflow-hidden bg-product p-6 text-center text-gray-100">
        <div className="max-w-md">
          <h1 className="font-sans mb-3 text-[22px] font-medium">Preview unavailable</h1>
          <p className="mb-6 text-sm text-gray-400">{error}</p>
          <a
            href="https://code.ladestack.in"
            className="inline-block rounded-lg bg-blue-500 px-4 py-2 text-sm font-medium text-white no-underline transition-colors hover:bg-blue-600"
          >
            Go to LadeStack Coder
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 h-screen w-screen overflow-hidden bg-white">
      <iframe
        title="Live Preview"
        srcDoc={srcDoc}
        sandbox="allow-scripts"
        className="block h-screen w-screen border-0"
      />

      <div className="fixed bottom-3 right-3 z-[2147483647] flex items-center gap-2">
        <a
          href="https://code.ladestack.in"
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full border border-white/10 bg-black/70 px-3 py-1.5 text-[11px] font-medium text-white/90 no-underline shadow-lg backdrop-blur-md transition-opacity hover:opacity-90"
        >
          Built with LadeStack Coder
        </a>

        <a
          href={editorUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] font-medium text-white/90 no-underline shadow-lg backdrop-blur-md transition-opacity hover:opacity-90"
        >
          <Code2 className="h-3 w-3" />
          <span>Open in Editor</span>
        </a>
      </div>
    </div>
  );
};

export default PreviewSharePage;
