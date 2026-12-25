import React, { useRef, useState } from 'react';
import { X, Upload, Image as ImageIcon, Loader2, StopCircle, AlertCircle } from 'lucide-react';
import {
  buildVisionProposal,
  fileToBase64Image,
  generateCodeFromScreenshot,
  getCompatibleVisionProviders,
  targetPathForFramework,
  validateVisionImage,
  VISION_FRAMEWORKS,
  VISION_MODELS,
  type VisionFrameworkId,
  type VisionMimeType,
  type VisionModelId,
  type VisionToCodeResponse,
} from '../../services/ai/visionToCodeService';
import type { ProposedFileEdit } from '../../services/ai/types';

export interface VisionToCodeModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  getExistingContent: (path: string) => string | undefined;
  onReviewDiff: (proposal: ProposedFileEdit) => void;
  projectId?: string;
}

export const VisionToCodeModal: React.FC<VisionToCodeModalProps> = ({
  isOpen,
  onClose,
  onOpenSettings,
  getExistingContent,
  onReviewDiff,
  projectId,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [imageName, setImageName] = useState('');
  const [imageMime, setImageMime] = useState<VisionMimeType>('image/png');
  const [imageSize, setImageSize] = useState(0);
  const [imageBase64, setImageBase64] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [framework, setFramework] = useState<VisionFrameworkId>('html-tailwind');
  const [model, setModel] = useState<VisionModelId>('gemini-3-flash-preview');
  const [instructions, setInstructions] = useState('');
  const [consent, setConsent] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VisionToCodeResponse | null>(null);

  if (!isOpen) return null;

  const providers = getCompatibleVisionProviders();
  const geminiProvider = providers[0];

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setResult(null);
    const check = validateVisionImage(file);
    if (!check.valid) {
      setError(check.error || 'Unsupported image file.');
      return;
    }
    try {
      const encoded = await fileToBase64Image(file);
      setImageName(file.name);
      setImageMime(file.type.toLowerCase() as VisionMimeType);
      setImageSize(file.size);
      setImageBase64(encoded.base64);
      setPreviewUrl(encoded.dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read image file.');
    }
  };

  const clearImage = () => {
    setImageName('');
    setImageSize(0);
    setImageBase64('');
    setPreviewUrl('');
    setResult(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleGenerate = async () => {
    if (!imageBase64 || isGenerating) return;
    setError(null);
    setResult(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setIsGenerating(true);
    try {
      const res = await generateCodeFromScreenshot({
        imageBase64,
        mimeType: imageMime,
        framework,
        model,
        userPrompt: instructions,
        consentToSendImage: consent,
        signal: controller.signal,
        projectId,
      });
      if (!res.ok) {
        setError(res.error || 'Vision-to-Code generation failed.');
      } else {
        setResult(res);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setIsGenerating(false);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleReviewAndApply = () => {
    if (!result || !result.ok) return;
    const existing = getExistingContent(result.targetPath);
    const proposal = buildVisionProposal(result, existing);
    onReviewDiff(proposal);
    onClose();
  };

  const targetPath = targetPathForFramework(framework);
  const canSubmit = Boolean(imageBase64 && consent && geminiProvider.configured && !isGenerating);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Vision to Code"
      data-testid="vision-to-code-modal"
    >
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1e1e1e)] text-[var(--vscode-foreground,#cccccc)] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--vscode-widget-border,#2b2b2b)] px-4 py-3">
          <div className="flex items-center gap-2">
            <ImageIcon className="h-4 w-4 text-[var(--vscode-focusBorder,#0078d4)]" />
            <h2 className="text-xs font-semibold uppercase tracking-wider">Vision to Code (BYOK)</h2>
          </div>
          <button
            type="button"
            aria-label="Close Vision to Code"
            onClick={() => {
              handleCancel();
              onClose();
            }}
            className="rounded p-1 hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          {/* BYOK Provider status */}
          <div className="flex items-center justify-between gap-2 rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[#252526] p-2.5 text-[11px]">
            <div>
              <div className="font-medium text-white">Provider: {geminiProvider.name}</div>
              <div className="text-[10px] text-[#9a9a9a]">
                {geminiProvider.configured
                  ? `Key configured (${geminiProvider.maskedKey}). Requests go via POST /api/vision-to-code.`
                  : 'No Gemini BYOK API key configured. Operator keys are disabled.'}
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenSettings}
              className="shrink-0 rounded border border-[var(--vscode-widget-border,#3c3c3c)] px-2 py-1 text-[10px] hover:bg-white/10"
            >
              {geminiProvider.configured ? 'Manage Key' : 'Add Key'}
            </button>
          </div>

          {/* Image Upload & Preview */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium">Screenshot (PNG, JPEG, or WebP, max 5 MB)</div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              data-testid="vision-file-input"
              onChange={(e) => {
                void handleFileSelected(e.target.files?.[0]);
              }}
              className="sr-only"
            />
            {!previewUrl ? (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex w-full flex-col items-center justify-center gap-1.5 rounded border border-dashed border-[var(--vscode-widget-border,#4a4a4a)] bg-[#252526] p-6 text-center hover:border-[var(--vscode-focusBorder,#0078d4)]"
              >
                <Upload className="h-5 w-5 text-[#9a9a9a]" />
                <span className="text-[11px] font-medium text-[#e0e0e0]">Select screenshot image</span>
                <span className="text-[10px] text-[#9a9a9a]">PNG, JPEG, or WebP up to 5 MB</span>
              </button>
            ) : (
              <div className="space-y-1.5 rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[#252526] p-2">
                <img
                  src={previewUrl}
                  alt={`Preview of ${imageName}`}
                  data-testid="vision-image-preview"
                  className="max-h-44 w-full rounded object-contain bg-[#141414]"
                />
                <div className="flex items-center justify-between text-[10px] text-[#9a9a9a]">
                  <span className="truncate">{imageName} ({Math.max(1, Math.round(imageSize / 1024))} KB, {imageMime})</span>
                  <button
                    type="button"
                    onClick={clearImage}
                    className="rounded px-2 py-0.5 text-[#f48771] hover:bg-white/10"
                  >
                    Remove
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Framework & Model selectors (accessible button groups, no native <select>) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <div className="text-[11px] font-medium">Target Output ({targetPath})</div>
              <div className="flex flex-col gap-1" role="radiogroup" aria-label="Target framework">
                {VISION_FRAMEWORKS.map((fw) => (
                  <button
                    key={fw.id}
                    type="button"
                    role="radio"
                    aria-checked={framework === fw.id}
                    data-testid={`vision-framework-${fw.id}`}
                    onClick={() => setFramework(fw.id)}
                    className={`rounded border px-2 py-1 text-left text-[11px] ${
                      framework === fw.id
                        ? 'border-[var(--vscode-focusBorder,#0078d4)] bg-[#04395e] text-white'
                        : 'border-[var(--vscode-widget-border,#3c3c3c)] bg-[#252526] hover:bg-white/10'
                    }`}
                  >
                    {fw.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-medium">Vision Model</div>
              <div className="flex flex-col gap-1" role="radiogroup" aria-label="Vision model">
                {VISION_MODELS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    aria-checked={model === m.id}
                    data-testid={`vision-model-${m.id}`}
                    onClick={() => setModel(m.id)}
                    className={`rounded border px-2 py-1 text-left text-[11px] ${
                      model === m.id
                        ? 'border-[var(--vscode-focusBorder,#0078d4)] bg-[#04395e] text-white'
                        : 'border-[var(--vscode-widget-border,#3c3c3c)] bg-[#252526] hover:bg-white/10'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Instructions */}
          <div className="space-y-1">
            <label htmlFor="vision-instructions" className="text-[11px] font-medium">
              Refinement Instructions (optional)
            </label>
            <textarea
              id="vision-instructions"
              data-testid="vision-instructions-input"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              rows={2}
              placeholder="Example: Use accessible button labels and keep mobile spacing compact."
              className="w-full rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[#141414] p-2 text-[11px] text-[#e0e0e0] focus:border-[var(--vscode-focusBorder,#0078d4)] focus:outline-none"
            />
          </div>

          {/* Explicit Consent Gate */}
          <label className="flex items-start gap-2 rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[#252526] p-2 text-[10px] leading-relaxed cursor-pointer">
            <input
              type="checkbox"
              checked={consent}
              data-testid="vision-consent-checkbox"
              onChange={(e) => setConsent(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I consent to sending this screenshot and instructions through POST /api/vision-to-code to my configured BYOK Gemini API key. Generated code will open in a diff viewer for approval before modifying any workspace file.
            </span>
          </label>

          {/* Error Display */}
          {error && (
            <div
              role="alert"
              data-testid="vision-error-box"
              className="flex items-start gap-2 rounded border border-[#f14c4c]/60 bg-[#251718] p-2 text-[11px] text-[#f48771]"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Generated Preview */}
          {result && result.ok && (
            <div className="space-y-1.5 rounded border border-[#4ec9b0]/50 bg-[#1a2422] p-2" data-testid="vision-result-box">
              <div className="flex items-center justify-between text-[10px] text-[#4ec9b0]">
                <span>Generated {result.targetPath} via {result.model}</span>
                <span>{result.code.length} chars</span>
              </div>
              <pre className="max-h-36 overflow-auto rounded border border-[var(--vscode-widget-border,#3c3c3c)] bg-[#141414] p-2 font-mono text-[10px] text-[#d4d4d4]">
                {result.code.slice(0, 1200)}{result.code.length > 1200 ? '\n...' : ''}
              </pre>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[var(--vscode-widget-border,#2b2b2b)] px-4 py-2.5">
          {isGenerating && (
            <button
              type="button"
              onClick={handleCancel}
              data-testid="vision-cancel-btn"
              className="inline-flex items-center gap-1 rounded border border-[#f14c4c]/60 bg-[#251718] px-3 py-1 text-[11px] text-[#f48771] hover:bg-[#3a1f21]"
            >
              <StopCircle className="h-3.5 w-3.5" />
              <span>Cancel</span>
            </button>
          )}
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => {
              void handleGenerate();
            }}
            data-testid="vision-generate-btn"
            className="inline-flex items-center gap-1.5 rounded bg-[var(--vscode-button-background,#0078d4)] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#026ec1] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImageIcon className="h-3.5 w-3.5" />}
            <span>{isGenerating ? 'Generating...' : 'Generate Code'}</span>
          </button>
          {result && result.ok && (
            <button
              type="button"
              onClick={handleReviewAndApply}
              data-testid="vision-review-diff-btn"
              className="rounded bg-[#2ea043] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#3fb950]"
            >
              Review Diff & Apply
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default VisionToCodeModal;
