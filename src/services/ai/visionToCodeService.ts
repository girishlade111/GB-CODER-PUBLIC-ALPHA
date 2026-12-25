/**
 * Vision-to-Code Client Service (FX-03).
 *
 * Connects the Code Assist UI to the existing `POST /api/vision-to-code` endpoint
 * using strictly user-supplied BYOK credentials. Zero operator keys, zero mock
 * generation, zero automatic file overwrite.
 */

import { keyManager } from './keyManager.ts';
import type { AiProviderId, ProposedFileEdit } from './types.ts';
import {
  completeAiOperation,
  createAiOperationId,
  recordAiOperation,
} from './aiOperationHistoryStore.ts';

export const ALLOWED_VISION_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type VisionMimeType = (typeof ALLOWED_VISION_MIME_TYPES)[number];

export const MAX_VISION_IMAGE_BYTES = 5 * 1024 * 1024;

export const VISION_FRAMEWORKS = [
  { id: 'html-tailwind', label: 'HTML + Tailwind', targetPath: 'vision-generated.html' },
  { id: 'react-tailwind', label: 'React + Tailwind', targetPath: 'src/VisionGenerated.jsx' },
  { id: 'html-vanilla', label: 'HTML + Vanilla CSS', targetPath: 'vision-generated.html' },
] as const;

export type VisionFrameworkId = (typeof VISION_FRAMEWORKS)[number]['id'];

export const VISION_MODELS = [
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (Fast)' },
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (Detailed)' },
] as const;

export type VisionModelId = (typeof VISION_MODELS)[number]['id'];

export interface VisionProviderStatus {
  id: AiProviderId;
  name: string;
  configured: boolean;
  maskedKey: string;
  endpointSupported: boolean;
  note: string;
}

export interface VisionImageValidationResult {
  valid: boolean;
  error?: string;
}

export interface VisionToCodeRequest {
  imageBase64: string;
  mimeType: VisionMimeType;
  framework: VisionFrameworkId;
  model: VisionModelId;
  userPrompt?: string;
  consentToSendImage: boolean;
  apiKey?: string;
  signal?: AbortSignal;
  projectId?: string;
}

export interface VisionToCodeResponse {
  ok: boolean;
  code: string;
  framework: VisionFrameworkId;
  model: string;
  targetPath: string;
  error?: string;
  statusCode?: number;
}

export function validateVisionImage(file: {
  type?: string;
  size?: number;
  name?: string;
}): VisionImageValidationResult {
  const mime = String(file.type || '').trim().toLowerCase();
  if (!(ALLOWED_VISION_MIME_TYPES as readonly string[]).includes(mime)) {
    return {
      valid: false,
      error: `Unsupported image type "${mime || 'unknown'}". Upload a PNG, JPEG, or WebP screenshot.`,
    };
  }
  const size = Number(file.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) {
    return {
      valid: false,
      error: 'Selected image file is empty.',
    };
  }
  if (size > MAX_VISION_IMAGE_BYTES) {
    const mb = (size / (1024 * 1024)).toFixed(2);
    return {
      valid: false,
      error: `Image (${mb} MB) exceeds the 5 MB limit. Choose a smaller screenshot.`,
    };
  }
  return { valid: true };
}

export function getCompatibleVisionProviders(): VisionProviderStatus[] {
  const hasGemini = keyManager.hasApiKey('gemini');
  return [
    {
      id: 'gemini',
      name: 'Google Gemini (BYOK)',
      configured: hasGemini,
      maskedKey: hasGemini ? keyManager.getMaskedKey('gemini') : '',
      endpointSupported: true,
      note: 'Supported by POST /api/vision-to-code via your own Gemini API key.',
    },
  ];
}

export function targetPathForFramework(framework: VisionFrameworkId): string {
  return VISION_FRAMEWORKS.find((f) => f.id === framework)?.targetPath ?? 'vision-generated.html';
}

export function redactApiKey(message: string, apiKey?: string): string {
  let safe = String(message || '');
  if (apiKey && apiKey.length >= 6) {
    safe = safe.split(apiKey).join('[REDACTED_API_KEY]');
  }
  return safe.replace(/AIza[0-9A-Za-z-_]{35}/g, '[REDACTED_API_KEY]');
}

export async function fileToBase64Image(file: File): Promise<{ base64: string; dataUrl: string }> {
  const validation = validateVisionImage(file);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid image file.');
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx < 0) {
        reject(new Error('Failed to encode image as base64.'));
        return;
      }
      resolve({ base64: dataUrl.slice(commaIdx + 1), dataUrl });
    };
    reader.onerror = () => reject(new Error('Failed to read selected image file.'));
    reader.readAsDataURL(file);
  });
}

export async function generateCodeFromScreenshot(
  request: VisionToCodeRequest,
  fetcher: typeof fetch = fetch,
): Promise<VisionToCodeResponse> {
  const targetPath = targetPathForFramework(request.framework);

  if (!request.consentToSendImage) {
    return {
      ok: false,
      code: '',
      framework: request.framework,
      model: request.model,
      targetPath,
      error: 'Explicit consent is required before sending your screenshot to the AI provider.',
    };
  }

  const approxBytes = Math.floor((String(request.imageBase64 || '').replace(/\s+/g, '').length * 3) / 4);
  const imgCheck = validateVisionImage({ type: request.mimeType, size: approxBytes });
  if (!imgCheck.valid) {
    return {
      ok: false,
      code: '',
      framework: request.framework,
      model: request.model,
      targetPath,
      error: imgCheck.error,
    };
  }

  const apiKey = (request.apiKey ?? keyManager.getApiKey('gemini') ?? '').trim();
  if (!apiKey) {
    return {
      ok: false,
      code: '',
      framework: request.framework,
      model: request.model,
      targetPath,
      statusCode: 401,
      error: 'No Gemini BYOK API key configured. Add your own Gemini API key in AI Settings (no operator key is used).',
    };
  }

  const opId = request.projectId ? createAiOperationId('vision') : null;
  if (opId && request.projectId) {
    recordAiOperation({
      id: opId,
      projectId: request.projectId,
      operationType: 'vision_to_code',
      status: 'started',
      providerId: 'gemini',
      providerName: 'Google Gemini (BYOK)',
      modelId: request.model,
      fileRef: targetPath,
      summary: `Vision-to-Code (${request.framework}) started.`,
    });
  }

  try {
    const resp = await fetcher('/api/vision-to-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: request.imageBase64.trim(),
        mimeType: request.mimeType,
        framework: request.framework,
        model: request.model,
        userPrompt: (request.userPrompt || '').trim(),
        apiKey,
      }),
      signal: request.signal,
    });

    const data = (await resp.json().catch(() => ({}))) as {
      code?: string;
      framework?: string;
      model?: string;
      error?: string;
    };

    if (!resp.ok) {
      const safeErr = redactApiKey(data.error || `Vision-to-Code request failed (HTTP ${resp.status}).`, apiKey);
      if (opId && request.projectId) {
        completeAiOperation({
          id: opId,
          projectId: request.projectId,
          status: 'failed',
          summary: `Vision-to-Code (${request.framework}) failed (HTTP ${resp.status}).`,
          errorSummary: safeErr,
          extraSecrets: [apiKey],
        });
      }
      return {
        ok: false,
        code: '',
        framework: request.framework,
        model: request.model,
        targetPath,
        statusCode: resp.status,
        error: safeErr,
      };
    }

    const code = typeof data.code === 'string' ? data.code.trim() : '';
    if (!code) {
      if (opId && request.projectId) {
        completeAiOperation({
          id: opId,
          projectId: request.projectId,
          status: 'failed',
          summary: `Vision-to-Code (${request.framework}) returned empty output.`,
          errorSummary: 'Empty response from vision provider.',
          extraSecrets: [apiKey],
        });
      }
      return {
        ok: false,
        code: '',
        framework: request.framework,
        model: data.model || request.model,
        targetPath,
        statusCode: 502,
        error: 'Vision provider returned empty code for this screenshot.',
      };
    }

    if (opId && request.projectId) {
      completeAiOperation({
        id: opId,
        projectId: request.projectId,
        status: 'completed',
        summary: `Vision-to-Code (${request.framework}) generated proposal for ${targetPath}.`,
      });
    }
    return {
      ok: true,
      code,
      framework: request.framework,
      model: data.model || request.model,
      targetPath,
      statusCode: resp.status,
    };
  } catch (err) {
    if (request.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      if (opId && request.projectId) {
        completeAiOperation({
          id: opId,
          projectId: request.projectId,
          status: 'cancelled',
          summary: `Vision-to-Code (${request.framework}) cancelled.`,
        });
      }
      return {
        ok: false,
        code: '',
        framework: request.framework,
        model: request.model,
        targetPath,
        error: 'Vision-to-Code generation cancelled.',
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    const safeErr = redactApiKey(`Vision-to-Code network error: ${msg}`, apiKey);
    if (opId && request.projectId) {
      completeAiOperation({
        id: opId,
        projectId: request.projectId,
        status: 'failed',
        summary: `Vision-to-Code (${request.framework}) failed.`,
        errorSummary: safeErr,
        extraSecrets: [apiKey],
      });
    }
    return {
      ok: false,
      code: '',
      framework: request.framework,
      model: request.model,
      targetPath,
      error: safeErr,
    };
  }
}

export function buildVisionProposal(
  result: VisionToCodeResponse,
  existingContent: string | undefined,
): ProposedFileEdit {
  const isModify = typeof existingContent === 'string' && existingContent.length > 0;
  const originalContent = existingContent ?? '';
  const addedLines = result.code ? result.code.split('\n').length : 0;
  const removedLines = isModify && originalContent ? originalContent.split('\n').length : 0;
  return {
    id: `vision-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    path: result.targetPath,
    action: isModify ? 'modify' : 'create',
    originalContent,
    newContent: result.code,
    addedLines,
    removedLines,
    explanation: `Generated from screenshot using ${result.model} (${result.framework}). Review diff before applying.`,
    status: 'pending',
  };
}
