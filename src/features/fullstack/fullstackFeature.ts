/**
 * Full-stack feature barrel — the single lazy chunk boundary.
 *
 * App imports this module with one dynamic `import()`, which keeps the
 * VS Code editor mode out of both the initial bundle and the import/detection
 * chunk. Remote sandbox execution (legacy E2B) has been removed; all execution
 * occurs locally inside browser runtimes.
 */
export { default as VSCodeMode } from '../../components/vscode/VSCodeMode';
