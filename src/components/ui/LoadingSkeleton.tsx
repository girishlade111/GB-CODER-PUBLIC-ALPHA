

interface LoadingSkeletonProps {
    variant?: 'page' | 'panel' | 'inline';
    className?: string;
}

export function LoadingSkeleton({ variant = 'page', className = '' }: LoadingSkeletonProps) {
    if (variant === 'inline') {
        return (
            <div className={`animate-pulse ${className}`}>
                <div className="h-4 bg-surface-hover rounded-[2px] w-3/4"></div>
            </div>
        );
    }

    if (variant === 'panel') {
        return (
            <div className={`bg-surface-raised border border-stroke-subtle rounded-[6px] p-6 ${className}`}>
                <div className="animate-pulse space-y-4">
                    <div className="h-6 bg-surface-hover rounded-[2px] w-1/4"></div>
                    <div className="h-4 bg-surface-hover rounded-[2px] w-full"></div>
                    <div className="h-4 bg-surface-hover rounded-[2px] w-5/6"></div>
                    <div className="h-4 bg-surface-hover rounded-[2px] w-4/6"></div>
                </div>
            </div>
        );
    }

    // Full page skeleton
    return (
        <div className={`min-h-screen bg-surface-canvas flex items-center justify-center p-4 ${className}`}>
            <div className="max-w-4xl w-full space-y-6">
                <div className="animate-pulse space-y-4">
                    {/* Header skeleton */}
                    <div className="h-12 bg-surface-raised border border-stroke-subtle rounded-[4px] w-full"></div>

                    {/* Content skeleton */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="h-64 bg-surface-raised border border-stroke-subtle rounded-[4px]"></div>
                        <div className="h-64 bg-surface-raised border border-stroke-subtle rounded-[4px]"></div>
                    </div>

                    <div className="space-y-3">
                        <div className="h-4 bg-surface-hover rounded-[2px] w-full"></div>
                        <div className="h-4 bg-surface-hover rounded-[2px] w-5/6"></div>
                        <div className="h-4 bg-surface-hover rounded-[2px] w-4/6"></div>
                    </div>
                </div>
            </div>
        </div>
    );
}

export default LoadingSkeleton;
