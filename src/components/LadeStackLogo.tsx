import React from 'react';
const gbcoderLogo = `${import.meta.env.BASE_URL || '/app/'}apple-touch-icon.png`;

interface LadeStackLogoProps {
  className?: string;
  size?: number;
  showText?: boolean;
  subtitle?: string;
  compactOnMobile?: boolean;
}

export const LadeStackLogo: React.FC<LadeStackLogoProps> = ({
  className = '',
  size = 24,
  showText = true,
  subtitle = 'GB Coder',
  compactOnMobile = false,
}) => {
  return (
    <div className={`flex items-center gap-2 sm:gap-2.5 select-none min-w-0 ${className}`}>
      {/* GB Coder App Logo Mark */}
      <img
        src={gbcoderLogo}
        alt="GB Coder Logo"
        width={size}
        height={size}
        className="shrink-0 object-contain drop-shadow-[0_2px_8px_rgba(180,83,9,0.25)] rounded"
        style={{ width: `${size}px`, height: `${size}px` }}
        aria-hidden="true"
      />

      {/* Brand Wordmark & IDE Badge */}
      {showText && (
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold text-sm tracking-tight text-content-primary flex items-center gap-1.5 font-sans min-w-0">
            <span className={compactOnMobile ? 'hidden sm:inline' : ''}>LadeStack</span>
            <span className={`text-content-muted font-normal ${compactOnMobile ? 'hidden sm:inline' : ''}`}>/</span>
            <span className={`font-medium truncate ${compactOnMobile ? 'text-content-primary sm:text-content-secondary' : 'text-content-secondary'}`}>
              {subtitle}
            </span>
          </span>
          <span className="hidden sm:inline-flex items-center rounded-[4px] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider bg-accent-subtle text-accent border border-accent/30">
            IDE
          </span>
        </div>
      )}
    </div>
  );
};

export default LadeStackLogo;
