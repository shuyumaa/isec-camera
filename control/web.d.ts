// For the check of public/ (tsconfig.web.json): what browsers have and TypeScript doesn't know yet.
declare function showDirectoryPicker(options?: { id?: string; mode?: 'read' | 'readwrite'; startIn?: string }): Promise<FileSystemDirectoryHandle>;
interface Navigator { connection?: EventTarget & { uplink?: number } }
interface Window { obsstudio?: unknown }
interface RTCRtpReceiver { playoutDelayHint?: number }
// Which element a selector finds is known from views/pages.ts, not from here.
interface ParentNode { querySelector(selectors: string): any; querySelectorAll(selectors: string): NodeListOf<any> }
interface Element { closest(selectors: string): any }
