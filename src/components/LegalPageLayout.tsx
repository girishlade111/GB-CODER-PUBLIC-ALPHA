import React from 'react';
import NavigationBar from '../components/NavigationBar';
import ExternalLibraryManager from '../components/ExternalLibraryManager';
import { ExternalLibrary } from '../services/externalLibraryService';

export interface LegalPageLayoutProps {
    onAutoSaveToggle: () => void;
    onRun: () => void;
    onOpenBuildFromPrompt: () => void;
    onExternalLibraryManagerToggle: () => void;
    autoSaveEnabled: boolean;
    setCurrentView: (view: string) => void;
    showExternalLibraryManager: boolean;
    externalLibraries: ExternalLibrary[];
    onLibrariesChange: (libraries: ExternalLibrary[]) => void;
    pageComponent: React.ReactNode;
}

export const LegalPageLayout: React.FC<LegalPageLayoutProps> = ({
    onAutoSaveToggle,
    onRun,
    onOpenBuildFromPrompt,
    onExternalLibraryManagerToggle,
    autoSaveEnabled,
    setCurrentView,
    showExternalLibraryManager,
    externalLibraries,
    onLibrariesChange,
    pageComponent
}) => {
    return (
        <div className="min-h-screen flex flex-col bg-surface-canvas text-content-primary transition-colors">
            <NavigationBar
                onAutoSaveToggle={onAutoSaveToggle}
                onRun={onRun}
                onOpenBuildFromPrompt={onOpenBuildFromPrompt}
                onExternalLibraryManagerToggle={onExternalLibraryManagerToggle}
                autoSaveEnabled={autoSaveEnabled}
                customActions={
                    <button
                        onClick={() => setCurrentView('editor')}
                        className="px-4 py-1.5 bg-accent hover:bg-accent-hover text-accent-fg text-xs font-medium rounded-[4px] transition-colors"
                    >
                        Back to Editor
                    </button>
                }
            />
            <div className="flex-1">
                {pageComponent}
            </div>
            <ExternalLibraryManager
                isOpen={showExternalLibraryManager}
                onClose={() => setCurrentView('editor')}
                libraries={externalLibraries}
                onLibrariesChange={onLibrariesChange}
            />
        </div>
    );
};

export default LegalPageLayout;
