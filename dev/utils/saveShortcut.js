/** Ctrl+S (Cmd+S on a Mac): the browser's "save page" unless stopped. */
export function isSaveShortcut(event) {
    return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key?.toLowerCase() === 's';
}
